import Darwin
import Foundation

/// The only external launch configuration the menu bar can reproduce.
/// Run process inspection and shutdown off the main thread.
struct ServerListener {
    let binary: URL
    let bundle: URL
    let dataDirectory: URL
    let preferences: ServerRuntimePreferences

    private var port: Int { preferences.port }

    var launchArguments: [String] {
        [
            "serve",
            "--host", preferences.bindMode.rawValue,
            "--port", String(port),
            "--data-dir", dataDirectory.path,
            "--app-bundle", bundle.path,
        ]
    }

    /// Match argv entries, including paths containing spaces. Unknown options
    /// (including --root and --worktree-root) cannot be preserved on restart.
    func matches(_ arguments: [String]) -> Bool {
        guard arguments.first == "serve" else { return false }
        var values = [String: String]()
        var args = arguments.dropFirst().makeIterator()
        while let argument = args.next() {
            let option = argument.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            let key = String(option[0])
            guard ["--host", "--port", "--data-dir", "--app-bundle"].contains(key),
                  values[key] == nil,
                  let value = option.count == 2 ? String(option[1]) : args.next()
            else { return false }
            values[key] = value
        }

        // The CLI defaults to 5177 and $HOME/.caffold, unlike the app.
        guard (values["--host"] ?? "127.0.0.1") == preferences.bindMode.rawValue,
              (values["--port"] ?? "5177") == String(port),
              let data = values["--data-dir"], samePath(data, dataDirectory)
        else { return false }
        return values["--app-bundle"].map { samePath($0, bundle) } ?? true
    }

    private func samePath(_ path: String, _ expected: URL) -> Bool {
        path.hasPrefix("/") &&
            URL(fileURLWithPath: path).resolvingSymlinksInPath().path == expected.resolvingSymlinksInPath().path
    }

    private enum Binding: Equatable {
        case available
        case listener(pid_t)
        case unknown
    }

    private func binding() -> Binding {
        // lsof's field format keeps the address, family and PID separate.
        // Refuse ambiguous results, including multiple listeners on the port.
        let process = Process()
        let output = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
        process.arguments = ["-nP", "-iTCP:\(port)", "-sTCP:LISTEN", "-Fptn"]
        process.standardOutput = output
        process.standardError = output
        do { try process.run() } catch { return .unknown }
        let fields = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            .split(separator: "\n")
        process.waitUntilExit()

        if process.terminationStatus == 1, fields.isEmpty {
            return canBind() ? .available : .unknown
        }
        let host = preferences.bindMode == .local ? "127.0.0.1" : "*"
        guard process.terminationStatus == 0, fields.count == 4,
              fields[0].first == "p", let pid = pid_t(fields[0].dropFirst()), pid > 1,
              fields[1].first == "f", fields[2] == "tIPv4", fields[3] == "n\(host):\(port)"
        else { return .unknown }
        return .listener(pid)
    }

    /// An empty lsof selection can also mean that the owner isn't visible.
    /// Probe the address without listening. The child still has to bind it.
    private func canBind() -> Bool {
        let socket = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard socket >= 0 else { return false }
        defer { Darwin.close(socket) }
        var reuse: Int32 = 1
        setsockopt(socket, SOL_SOCKET, SO_REUSEADDR, &reuse, socklen_t(MemoryLayout<Int32>.size))
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr(preferences.bindMode.rawValue)
        address.sin_port = UInt16(port).bigEndian
        return withUnsafePointer(to: &address) { pointer in
            pointer.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(socket, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) == 0
            }
        }
    }

    func isListening(_ child: Process) -> Bool {
        binding() == .listener(child.processIdentifier) && child.isRunning
    }

    func inspect(previous: ServerIdentity? = nil) -> ServerPort {
        let binding = binding()
        if binding == .available {
            // The listener may close before the old process finishes shutdown.
            if let previous, previous.isStillRunning { return .waitingForExit(previous) }
            return .available
        }
        guard case let .listener(pid) = binding, var token = processToken(pid),
              audit_token_to_euid(token) == geteuid(), audit_token_to_ruid(token) == getuid()
        else { return .inUse }

        var path = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
        guard proc_pidpath_audittoken(&token, &path, UInt32(path.count)) > 0,
              samePath(String(cString: path), binary),
              let arguments = processArguments(pid), matches(arguments)
        else { return .inUse }
        return .external(ServerIdentity(pid: pid, version: audit_token_to_pidversion(token)))
    }

    /// The menu's observation may be stale. Watch for exit before signaling,
    /// and address SIGTERM to the same kernel identity even if the PID is reused.
    func stop(_ server: ServerIdentity, timeout: Int = 20) -> Bool {
        guard inspect() == .external(server),
              var token = processToken(server.pid), server.matches(token)
        else { return false }

        let queue = kqueue()
        guard queue >= 0 else { return false }
        defer { Darwin.close(queue) }
        var event = kevent(
            ident: UInt(server.pid), filter: Int16(EVFILT_PROC),
            flags: UInt16(EV_ADD | EV_ONESHOT), fflags: UInt32(NOTE_EXIT), data: 0, udata: nil
        )
        guard kevent(queue, &event, 1, nil, 0, nil) == 0,
              proc_signal_with_audittoken(&token, SIGTERM) == 0
        else { return false }

        var deadline = timespec(tv_sec: timeout, tv_nsec: 0)
        return kevent(queue, nil, 0, &event, 1, &deadline) == 1
            && event.fflags & UInt32(NOTE_EXIT) != 0
    }
}

private extension ServerIdentity {
    func matches(_ token: audit_token_t) -> Bool {
        audit_token_to_pid(token) == pid && audit_token_to_pidversion(token) == version
    }

    var isStillRunning: Bool {
        if let token = processToken(pid) { return matches(token) }
        return Darwin.kill(pid, 0) == 0 || errno != ESRCH
    }
}

private func processToken(_ pid: pid_t) -> audit_token_t? {
    var task = mach_port_t()
    guard task_name_for_pid(mach_task_self_, pid, &task) == KERN_SUCCESS else { return nil }
    defer { mach_port_deallocate(mach_task_self_, task) }
    var token = audit_token_t()
    var count = mach_msg_type_number_t(MemoryLayout<audit_token_t>.size / MemoryLayout<integer_t>.size)
    let result = withUnsafeMutablePointer(to: &token) { pointer in
        pointer.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            task_info(task, task_flavor_t(TASK_AUDIT_TOKEN), $0, &count)
        }
    }
    guard result == KERN_SUCCESS, audit_token_to_pid(token) == pid else { return nil }
    return token
}

/// KERN_PROCARGS2 contains argc, the executable path, padding, then the
/// NUL-terminated arguments. Read only argc entries and discard the environment.
private func processArguments(_ pid: pid_t) -> [String]? {
    var query = [CTL_KERN, KERN_PROCARGS2, pid]
    var size = sysconf(_SC_ARG_MAX)
    guard size > 0 else { return nil }
    var bytes = [UInt8](repeating: 0, count: size)
    guard sysctl(&query, 3, &bytes, &size, nil, 0) == 0, size > MemoryLayout<Int32>.size else { return nil }

    let count = bytes.withUnsafeBytes { $0.loadUnaligned(as: Int32.self) }
    var rest = bytes[MemoryLayout<Int32>.size..<size]
    guard count >= 2, let end = rest.firstIndex(of: 0) else { return nil }
    rest = rest[end...].drop(while: { $0 == 0 })

    var arguments = [String]()
    for index in 0..<count {
        guard let end = rest.firstIndex(of: 0),
              let value = String(bytes: rest[..<end], encoding: .utf8)
        else { return nil }
        if index > 0 { arguments.append(value) }
        rest = rest[(end + 1)...]
    }
    return arguments
}
