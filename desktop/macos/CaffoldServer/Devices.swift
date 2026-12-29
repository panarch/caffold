import AppKit
import Foundation

struct PairingKey: Decodable {
    let key: String
    let expiresAt: TimeInterval
}

/// The menu bar is listed, rotates and can be revoked just like a browser.
/// The only request using the host file is for a five-minute pairing key.
final class MenuDevice {
    private let directory: URL
    private var file: URL { directory.appendingPathComponent("menu.cookie") }

    private(set) var session = MenuDevice.localSession()
    private var checking = false

    init(dataDirectory: URL) {
        directory = dataDirectory.appendingPathComponent("auth")
    }

    @MainActor
    func connect(
        at base: URL,
        register: Bool = false,
        active: Bool = false
    ) async throws -> Bool {
        guard !checking, let port = base.port else { throw CancellationError() }

        checking = true
        defer { checking = false }

        let origin = "http://127.0.0.1:\(port)"
        var headers = [
            "Origin": origin,
            "X-Caffold": "1",
            "User-Agent": "Caffold Server/macOS"
        ]

        let saved = FileManager.default.fileExists(atPath: file.path)
        let pairing = register || !saved
        if !pairing {
            let token = try String(contentsOf: file, encoding: .utf8)
            headers["Cookie"] = "caffold-\(port)=\(token)"
        }

        let client = Self.localSession(headers: headers)
        defer { client.finishTasksAndInvalidate() }

        let path = pairing ? "pair" : active ? "activity" : "session"
        var request = URLRequest(url: base.appendingPathComponent("api/auth/\(path)"))
        request.httpMethod = pairing || active ? "POST" : "HEAD"
        request.timeoutInterval = 5

        if pairing {
            let key = try await issue(at: base)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(["key": key.key])
        }

        let (_, response) = try await client.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw ServerAPIError.invalidResponse
        }

        if http.statusCode == 401 {
            session.invalidateAndCancel()
            session = Self.localSession()
            // Leave the file in place. Reopening the menu must not undo a revocation.
            return false
        }

        guard (200...299).contains(http.statusCode) else {
            throw ServerAPIError.invalidResponse
        }

        if let field = http.value(forHTTPHeaderField: "Set-Cookie"),
           let cookie = field.split(separator: ";").first,
           cookie.hasPrefix("caffold-\(port)="),
           let token = cookie.split(separator: "=").last {
            try Data(token.utf8).write(to: file, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
            headers["Cookie"] = String(cookie)
        }

        guard headers["Cookie"] != nil else {
            throw ServerAPIError.invalidResponse
        }

        session.finishTasksAndInvalidate()
        session = Self.localSession(headers: headers)
        return true
    }

    func issue(at base: URL) async throws -> PairingKey {
        let hostFile = directory.appendingPathComponent("host.key")
        let host = try String(contentsOf: hostFile, encoding: .utf8).split(separator: "\n")
        guard host.count == 2, Int(host[0]) == base.port else {
            throw ServerAPIError.invalidResponse
        }

        var request = URLRequest(url: base.appendingPathComponent("api/auth/pairing-keys"))
        request.httpMethod = "POST"
        request.timeoutInterval = 5
        request.setValue(String(host[1]), forHTTPHeaderField: "X-Caffold-Host")

        let client = Self.localSession()
        defer { client.finishTasksAndInvalidate() }

        let (data, response) = try await client.data(for: request)
        guard (response as? HTTPURLResponse)?.statusCode == 200 else {
            throw ServerAPIError.invalidResponse
        }

        return try JSONDecoder().decode(PairingKey.self, from: data)
    }

    private static func localSession(headers: [String: String] = [:]) -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.connectionProxyDictionary = [:]
        config.httpAdditionalHeaders = headers

        return URLSession(configuration: config, delegate: LocalRequests(), delegateQueue: nil)
    }
}

@MainActor
func showPairingKey(_ issued: PairingKey, isCurrent: @escaping () -> Bool) {
    let alert = NSAlert()
    alert.messageText = "Add Device"
    alert.informativeText = "Enter this key once in the browser you want to connect."

    let key = NSTextField(labelWithString: issued.key)
    key.font = .monospacedSystemFont(ofSize: NSFont.systemFontSize, weight: .medium)
    key.isSelectable = true
    let remaining = NSTextField(labelWithString: "Key expired. Request a new key.")

    let content = NSStackView(views: [key, remaining])
    content.orientation = .vertical
    content.alignment = .leading
    content.frame.size = content.fittingSize
    alert.accessoryView = content

    let copy = alert.addButton(withTitle: "Copy")
    alert.addButton(withTitle: "Close").keyEquivalent = "\u{1b}"

    func update() {
        let seconds = max(0, Int(ceil(issued.expiresAt - Date().timeIntervalSince1970)))
        copy.isEnabled = seconds > 0 && isCurrent()
        if !copy.isEnabled {
            key.stringValue = ""
        }

        remaining.stringValue = copy.isEnabled
            ? String(format: "%02d:%02d remaining", seconds / 60, seconds % 60)
            : "Key expired. Request a new key."
    }

    update()
    let timer = Timer(timeInterval: 1, repeats: true) { _ in
        MainActor.assumeIsolated { update() }
    }
    RunLoop.main.add(timer, forMode: .modalPanel)
    defer { timer.invalidate() }

    NSApp.activate(ignoringOtherApps: true)
    if alert.runModal() == .alertFirstButtonReturn,
       isCurrent(),
       Date().timeIntervalSince1970 < issued.expiresAt {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(issued.key, forType: .string)
    }
}

/// Only the local server may receive the owner file or a session cookie.
private final class LocalRequests: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
