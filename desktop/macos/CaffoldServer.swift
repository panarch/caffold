import AppKit
import Foundation

private struct ServerSettings: Codable {
    let name: String
}

private struct UpdateServerSettingsRequest: Encodable {
    let name: String
}

final class CaffoldServer: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private var serverProcess: Process?
    private var serverDiagnostics: OwnedServerDiagnostics?
    private var logHandle: FileHandle?

    private var statusItem: NSStatusItem?
    private var statusMenuItem: NSMenuItem?
    private var openMenuItem: NSMenuItem?
    private var settingsMenuItem: NSMenuItem?
    private var addDeviceItem: NSMenuItem?
    private lazy var menuDevice = MenuDevice(dataDirectory: dataDirectory)
    private var needsRegistration = false
    private var stopMenuItem: NSMenuItem?
    private var restartMenuItem: NSMenuItem?
    private var tailscaleStatusMenuItem: NSMenuItem?
    private var tailscaleToggleMenuItem: NSMenuItem?
    private var tailnetURLMenuItem: NSMenuItem?
    private var agentsHeaderMenuItem: NSMenuItem?
    private var agentMenuItems: [NSMenuItem] = []
    private var shownAgentSection = AgentSection.waiting("Checking...")
    private var gitStatusMenuItem: NSMenuItem?
    private var githubStatusMenuItem: NSMenuItem?
    private var voiceStatusMenuItem: NSMenuItem?
    private var updateMenuItem: NSMenuItem?

    private var updater: ApplicationUpdater?
    private var preferences = ServerRuntimePreferences.load()
    private var lastTailscaleStatus: TailscaleStatus?
    private var lifecycle = ServerLifecycle()
    private var configureTailscaleAfterRestart = false
    private var inspectionNumber = 0

    private var listener: ServerListener {
        ServerListener(
            binary: Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/caffold"),
            bundle: Bundle.main.bundleURL,
            dataDirectory: dataDirectory,
            preferences: preferences
        )
    }

    private var localURL: URL {
        URL(string: "http://127.0.0.1:\(preferences.port)/")!
    }

    private var healthURL: URL {
        localURL.appendingPathComponent("api/health")
    }

    private var settingsURL: URL {
        localURL.appendingPathComponent("api/server/settings")
    }

    private var agentStatusURL: URL {
        localURL.appendingPathComponent("api/agent/installations")
    }

    private var voiceStatusURL: URL {
        localURL.appendingPathComponent("api/voice/status")
    }

    private var tailscaleStatusURL: URL {
        localURL.appendingPathComponent("api/tailscale/status")
    }

    private var tailscaleServeURL: URL {
        localURL.appendingPathComponent("api/tailscale/serve")
    }

    private lazy var applicationSupportDirectory: URL = {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Caffold", isDirectory: true)
    }()

    private lazy var dataDirectory = applicationSupportDirectory
        .appendingPathComponent("data", isDirectory: true)

    private lazy var logDirectory: URL = {
        FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Logs/Caffold", isDirectory: true)
    }()

    private lazy var logURL = logDirectory.appendingPathComponent("caffold.log")

    func applicationDidFinishLaunching(_ notification: Notification) {
        ProcessInfo.processInfo.disableAutomaticTermination(
            "Caffold Server keeps the local review server available"
        )
        ProcessInfo.processInfo.disableSuddenTermination()
        NSApp.setActivationPolicy(.accessory)
        installStatusMenu()
        installUpdater()
        renderServerPhase()
        updater?.checkAutomatically()

        inspectPort()
    }

    func applicationShouldHandleReopen(
        _ sender: NSApplication,
        hasVisibleWindows flag: Bool
    ) -> Bool {
        openCaffold()
        return true
    }

    func applicationWillTerminate(_ notification: Notification) {
        inspectionNumber += 1
        let needsCapture = lifecycle.phase == .notResponding || lifecycle.phase == .restarting
        apply(.quitRequested)
        if let serverProcess, serverProcess.isRunning {
            if let capture = serverDiagnostics?.captureBeforeStopping(
                reason: "application termination", requireCapture: needsCapture
            ) {
                appendLog(capture.description)
            }
            let outcome = terminateOwnedProcess(serverProcess)
            appendLog("Owned server \(outcome.description) during application termination.")
        }
        try? logHandle?.close()
    }

    private func installStatusMenu() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let button = item.button {
            button.image = menuBarIcon()
            button.toolTip = "Caffold Server"
        }

        item.menu = makeStatusMenu()
        statusItem = item
    }

    private func makeStatusMenu() -> NSMenu {
        let menu = NSMenu()
        menu.delegate = self
        menu.autoenablesItems = false

        let open = actionItem("Open Caffold", action: #selector(openCaffold), key: "o")
        menu.addItem(open)
        openMenuItem = open

        menu.addItem(.separator())
        let status = makeStatusItem("Checking server...")
        menu.addItem(status)
        statusMenuItem = status

        menu.addItem(submenuItem("Remote Access", menu: makeRemoteAccessMenu()))
        menu.addItem(submenuItem("Devices", menu: makeDevicesMenu()))

        let settings = actionItem("Server Settings…", action: #selector(showServerSettings), key: ",")
        menu.addItem(settings)
        settingsMenuItem = settings

        menu.addItem(.separator())
        menu.addItem(submenuItem("System Status", menu: makeSystemStatusMenu()))
        menu.addItem(actionItem("Show Logs", action: #selector(showLogs), key: "l"))

        menu.addItem(.separator())
        let update = actionItem("Check for Updates…", action: #selector(checkForUpdates))
        menu.addItem(update)
        updateMenuItem = update
        menu.addItem(actionItem("About Caffold Server", action: #selector(showAbout)))

        menu.addItem(.separator())
        let restart = actionItem("Restart Server", action: #selector(restartServer))
        restart.isEnabled = false
        menu.addItem(restart)
        restartMenuItem = restart

        let stop = actionItem("Stop Server", action: #selector(stopServer))
        menu.addItem(stop)
        stopMenuItem = stop
        menu.addItem(actionItem("Quit", action: #selector(quit), key: "q"))
        return menu
    }

    private func makeRemoteAccessMenu() -> NSMenu {
        let menu = NSMenu()

        let tailscaleStatus = makeStatusItem("Tailscale · Checking...")
        menu.addItem(tailscaleStatus)
        tailscaleStatusMenuItem = tailscaleStatus

        let tailnetURL = actionItem("Open Tailnet URL", action: #selector(openTailnetURL))
        tailnetURL.isEnabled = false
        menu.addItem(tailnetURL)
        tailnetURLMenuItem = tailnetURL

        let tailscaleToggle = actionItem(
            "Turn On Tailscale Serve",
            action: #selector(toggleTailscaleServe),
            key: "t"
        )
        tailscaleToggle.isEnabled = false
        menu.addItem(tailscaleToggle)
        tailscaleToggleMenuItem = tailscaleToggle
        return menu
    }

    private func makeSystemStatusMenu() -> NSMenu {
        let menu = NSMenu()
        let agentsHeader = NSMenuItem.sectionHeader(title: "Agents")
        menu.addItem(agentsHeader)
        agentsHeaderMenuItem = agentsHeader
        showAgentSection(shownAgentSection)

        menu.addItem(.separator())
        menu.addItem(.sectionHeader(title: "Integrations"))

        let gitStatus = makeIntegrationItem("Git")
        menu.addItem(gitStatus)
        gitStatusMenuItem = gitStatus

        let githubStatus = makeIntegrationItem("GitHub CLI")
        menu.addItem(githubStatus)
        githubStatusMenuItem = githubStatus

        let voiceStatus = makeIntegrationItem("Voice")
        menu.addItem(voiceStatus)
        voiceStatusMenuItem = voiceStatus
        return menu
    }

    private func makeDevicesMenu() -> NSMenu {
        let menu = NSMenu()

        let add = actionItem("Add Device…", action: #selector(addDevice))
        menu.addItem(add)
        addDeviceItem = add

        return menu
    }

    @objc private func addDevice() {
        guard lifecycle.phase.canAccessServer else { return }

        let generation = lifecycle.generation

        Task { @MainActor in
            do {
                let key = try await menuDevice.issue(at: localURL)
                guard generation == lifecycle.generation, lifecycle.phase.canAccessServer else { return }

                showPairingKey(key) { [weak self] in
                    self?.lifecycle.generation == generation && self?.lifecycle.phase.canAccessServer == true
                }
            } catch {
                presentError("Could not add a device", detail: "Check the local Caffold server and try again.")
            }
        }
    }

    func menuWillOpen(_ menu: NSMenu) {
        refreshSystemStatus()
        updater?.refreshIfStale()
    }

    private func installUpdater() {
        guard
            let updateMenuItem,
            let currentVersion = Bundle.main.object(
                forInfoDictionaryKey: "CFBundleShortVersionString"
            ) as? String
        else {
            updateMenuItem?.title = "Updates unavailable"
            updateMenuItem?.isEnabled = false
            return
        }

        updater = ApplicationUpdater(
            currentVersion: currentVersion,
            bundleURL: Bundle.main.bundleURL,
            dataDirectory: dataDirectory,
            menuItem: updateMenuItem,
            serverIsExternal: { [weak self] in
                self?.lifecycle.phase.canInstallUpdate != true
            },
            serverPort: { [weak self] in
                self?.preferences.port ?? 5178
            },
            logger: { [weak self] message in
                self?.appendLog(message)
            }
        )
    }

    private func submenuItem(_ title: String, menu: NSMenu) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        menu.autoenablesItems = false
        item.submenu = menu
        return item
    }

    private func makeStatusItem(_ title: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.isEnabled = false
        return item
    }

    private func actionItem(
        _ title: String,
        action: Selector,
        key: String = ""
    ) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.target = self
        return item
    }

    private func makeIntegrationItem(_ name: String) -> NSMenuItem {
        let item = NSMenuItem(title: name, action: nil, keyEquivalent: "")
        applyIntegrationStatus(.checking(name), to: item)
        return item
    }

    private func menuBarIcon() -> NSImage {
        guard
            let url = Bundle.main.url(forResource: "CaffoldMenuIcon", withExtension: "png"),
            let image = NSImage(contentsOf: url)
        else {
            return NSImage(size: NSSize(width: 18, height: 18))
        }

        image.size = NSSize(width: 18, height: 18)
        image.isTemplate = false
        return image
    }

    private func setStatus(_ status: String) {
        DispatchQueue.main.async { [weak self] in
            self?.statusMenuItem?.title = status
        }
    }

    /// The one place the server's phase changes. The status row and the
    /// restart item follow the phase, and a server's first answer finishes its
    /// startup whichever health check brings it.
    @discardableResult
    private func apply(_ event: ServerEvent) -> Bool {
        let previous = lifecycle.phase
        guard lifecycle.handle(event) else { return false }
        renderServerPhase()
        if previous == .starting, lifecycle.phase == .ready {
            serverDidBecomeReady()
        }
        return true
    }

    private func renderServerPhase() {
        let presentation = lifecycle.phase.presentation(
            bindMode: preferences.bindMode,
            port: preferences.port
        )
        setStatus(presentation.status)
        openMenuItem?.isEnabled = lifecycle.phase.canAccessServer
        settingsMenuItem?.isEnabled = lifecycle.phase.canAccessServer
        addDeviceItem?.isEnabled = lifecycle.phase.canAccessServer
        stopMenuItem?.isHidden = !lifecycle.phase.canStop
        restartMenuItem?.title = presentation.control
        restartMenuItem?.isEnabled = presentation.controlEnabled
        if !lifecycle.phase.canAccessServer {
            tailscaleToggleMenuItem?.isEnabled = false
            tailnetURLMenuItem?.isEnabled = false
            tailscaleStatusMenuItem?.title = "Tailscale · Server unavailable"
            lastTailscaleStatus = nil
            showAgentSection(.waiting("Server unavailable"))
            voiceStatusMenuItem?.isEnabled = false
        }
    }

    /// A port probe, including a fresh one for every Start, is the only way
    /// to reach startServer. A failed health request never authorizes a launch.
    private func inspectPort(stopping target: ServerIdentity? = nil) {
        guard serverProcess == nil else { return }
        let listener = listener
        let previous = target ?? lifecycle.phase.observedServer
        let generation = lifecycle.generation
        inspectionNumber += 1
        let number = inspectionNumber
        DispatchQueue.global(qos: .userInitiated).async {
            let stopped = target.map { listener.stop($0) } ?? true
            let port = listener.inspect(previous: stopped && target != nil ? nil : previous)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.inspectionNumber == number, self.lifecycle.generation == generation,
                      self.serverProcess == nil else { return }
                let checking = self.lifecycle.phase == .checking
                let restarting = self.lifecycle.phase == .restarting
                if stopped, port == .available, restarting || checking {
                    self.startServer()
                    return
                }

                self.apply(.inspected(port))
                if !stopped {
                    self.presentError("Could not confirm server shutdown", detail: "Check the server and try again.")
                } else if restarting {
                    self.presentError("Could not restart Caffold", detail: "Port \(self.preferences.port) is in use.")
                }

                guard case .external = self.lifecycle.phase else { return }
                self.connectMenu(
                    active: !checking,
                    configure: checking && self.preferences.autoStartTailscaleServe
                )
            }
        }
    }

    private func refreshSystemStatus() {
        switch lifecycle.phase {
        case .stopped, .external, .portInUse, .waitingForExit:
            inspectPort()
        case .ready, .notResponding:
            let generation = lifecycle.generation
            checkHealth { [weak self] answered in
                guard let self, self.apply(.healthAnswered(answered, generation: generation)) else { return }
                if answered { self.connectMenu(active: true) }
            }
        case .checking, .starting, .restarting, .stopping:
            break
        }
    }

    private func refreshIntegrations() {
        let generation = lifecycle.generation
        showAgentSection(
            agentSection(after: .unanswered(.checking, "Checking..."), showing: shownAgentSection)
        )
        applyIntegrationStatus(.checking("Git"), to: gitStatusMenuItem)
        applyIntegrationStatus(.checking("GitHub CLI"), to: githubStatusMenuItem)
        applyIntegrationStatus(.checking("Voice"), to: voiceStatusMenuItem)
        tailscaleStatusMenuItem?.title = "Tailscale · Checking..."
        tailscaleToggleMenuItem?.isEnabled = false
        tailnetURLMenuItem?.isEnabled = false

        probeAgentStatus(url: agentStatusURL, session: menuDevice.session) { [weak self] answer in
            guard let self, self.lifecycle.generation == generation,
                  self.lifecycle.phase.canAccessServer else { return }

            self.showAgentSection(agentSection(after: answer, showing: self.shownAgentSection))
        }

        probeGitStatus { [weak self] status in
            self?.applyIntegrationStatus(status, to: self?.gitStatusMenuItem)
        }

        probeGithubStatus { [weak self] status in
            self?.applyIntegrationStatus(status, to: self?.githubStatusMenuItem)
        }

        probeVoiceStatus(url: voiceStatusURL, session: menuDevice.session) { [weak self] status in
            guard let self, self.lifecycle.generation == generation,
                  self.lifecycle.phase.canAccessServer else { return }

            self.applyIntegrationStatus(status, to: self.voiceStatusMenuItem)
        }

        probeTailscaleStatus(url: tailscaleStatusURL, session: menuDevice.session) { [weak self] status in
            guard let self, self.lifecycle.generation == generation,
                  self.lifecycle.phase.canAccessServer else { return }

            self.applyTailscaleStatus(status)
        }
    }

    private func applyTailscaleStatus(_ status: TailscaleStatus) {
        lastTailscaleStatus = status
        tailscaleStatusMenuItem?.title = status.title
        tailnetURLMenuItem?.isEnabled = status.serveEnabled && status.tailnetURL != nil
        tailscaleToggleMenuItem?.title = status.serveEnabled
            ? "Turn Off Tailscale Serve"
            : "Turn On Tailscale Serve"
        tailscaleToggleMenuItem?.isEnabled = status.canToggleServe
    }

    private func applyIntegrationStatus(
        _ status: IntegrationStatus,
        to item: NSMenuItem?
    ) {
        guard let item else { return }
        item.title = status.name
        item.image = integrationStatusImage(status.state)
        item.isEnabled = true

        let submenu = NSMenu()
        let statusDetail = NSMenuItem(
            title: "Status · \(status.status)",
            action: nil,
            keyEquivalent: ""
        )
        statusDetail.isEnabled = false
        submenu.addItem(statusDetail)
        if !status.details.isEmpty {
            submenu.addItem(.separator())
        }
        for entry in status.details {
            let detail = NSMenuItem(
                title: "\(entry.label) · \(entry.value)",
                action: nil,
                keyEquivalent: ""
            )
            detail.isEnabled = false
            submenu.addItem(detail)
        }
        item.submenu = submenu
    }

    /// Puts the Agents section in the menu: the line saying why there are no
    /// rows yet, or a row per agent. Rows for the same agents are updated where
    /// they stand, so an open menu does not jump.
    private func showAgentSection(_ section: AgentSection) {
        shownAgentSection = section
        switch section {
        case let .waiting(status):
            if agentMenuItems.count == 1, agentMenuItems[0].representedObject == nil {
                agentMenuItems[0].title = status
            } else {
                replaceAgentMenuItems(with: [makeStatusItem(status)])
            }
        case let .agents(agents):
            if agentMenuItems.map({ $0.representedObject as? String })
                != agents.map({ $0.provider as String? })
            {
                replaceAgentMenuItems(with: agents.map { agent in
                    let item = NSMenuItem(title: agent.status.name, action: nil, keyEquivalent: "")
                    item.representedObject = agent.provider
                    return item
                })
            }

            for (item, agent) in zip(agentMenuItems, agents) {
                applyIntegrationStatus(agent.status, to: item)
                let settings = NSMenuItem(
                    title: "Open \(agent.status.name) Settings...",
                    action: #selector(openAgentSettings(_:)),
                    keyEquivalent: ""
                )
                settings.target = self
                settings.representedObject = agent.provider
                item.submenu?.addItem(.separator())
                item.submenu?.addItem(settings)
            }
        }
    }

    private func replaceAgentMenuItems(with items: [NSMenuItem]) {
        guard let header = agentsHeaderMenuItem, let menu = header.menu else { return }
        agentMenuItems.forEach(menu.removeItem)
        for (offset, item) in items.enumerated() {
            menu.insertItem(item, at: menu.index(of: header) + 1 + offset)
        }
        agentMenuItems = items
    }

    private func integrationStatusImage(_ state: IntegrationState) -> NSImage? {
        let symbol: String
        switch state {
        case .checking:
            symbol = "arrow.clockwise.circle"
        case .ready:
            symbol = "checkmark.circle.fill"
        case .notInstalled:
            symbol = "circle.dashed"
        case .attention:
            symbol = "exclamationmark.triangle.fill"
        case .unavailable:
            symbol = "xmark.circle.fill"
        }
        let image = NSImage(
            systemSymbolName: symbol,
            accessibilityDescription: "Integration status: \(state)"
        )
        image?.isTemplate = true
        return image
    }

    private func startServer() {
        do {
            try FileManager.default.createDirectory(
                at: dataDirectory,
                withIntermediateDirectories: true
            )
            try FileManager.default.createDirectory(
                at: logDirectory,
                withIntermediateDirectories: true
            )
            if !FileManager.default.fileExists(atPath: logURL.path) {
                FileManager.default.createFile(atPath: logURL.path, contents: nil)
            }

            let handle = try FileHandle(forWritingTo: logURL)
            try handle.seekToEnd()
            logHandle = handle

            let process = Process()
            process.executableURL = listener.binary
            process.arguments = listener.launchArguments
            process.currentDirectoryURL = FileManager.default.homeDirectoryForCurrentUser
            process.environment = caffoldEnvironment()
            process.standardOutput = handle
            process.standardError = handle
            process.terminationHandler = { [weak self] process in
                DispatchQueue.main.async {
                    guard let self, self.serverProcess === process else { return }
                    self.serverDiagnostics?.stop()
                    self.serverDiagnostics = nil
                    self.serverProcess = nil
                    try? self.logHandle?.close()
                    self.logHandle = nil
                    let startAgain = self.lifecycle.phase == .restarting
                    self.apply(.exited(process.terminationStatus))
                    if startAgain {
                        self.inspectPort()
                    }
                }
            }

            try process.run()
            serverProcess = process
            startDiagnostics(for: process)
            apply(.launched)
            waitForHealth(attemptsRemaining: 80, generation: lifecycle.generation)
        } catch {
            apply(.launchFailed)
            presentError("Caffold could not start", detail: error.localizedDescription)
        }
    }

    private func startDiagnostics(for process: Process) {
        serverDiagnostics = OwnedServerDiagnostics(
            process: process,
            healthURL: healthURL,
            directory: dataDirectory.appendingPathComponent("diagnostics/stalls", isDirectory: true)
        ) { [weak self] capture in
            DispatchQueue.main.async { self?.appendLog(capture.description) }
        }
    }

    private func waitForHealth(attemptsRemaining: Int, generation: Int) {
        checkHealth { [weak self] answered in
            guard
                let self,
                self.lifecycle.phase == .starting,
                self.lifecycle.generation == generation
            else { return }
            if answered {
                self.apply(.healthAnswered(true, generation: generation))
                return
            }

            guard attemptsRemaining > 0 else {
                self.apply(.startupExpired)
                self.presentError(
                    "Caffold did not become ready",
                    detail: "Review \(self.logURL.path) for startup errors."
                )
                return
            }

            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                self.waitForHealth(
                    attemptsRemaining: attemptsRemaining - 1,
                    generation: generation
                )
            }
        }
    }

    private func serverDidBecomeReady() {
        updater?.serverDidBecomeReady()

        connectMenu(
            active: false,
            configure: preferences.autoStartTailscaleServe || configureTailscaleAfterRestart
        )
        configureTailscaleAfterRestart = false
    }

    private func connectMenu(active: Bool, configure: Bool = false, register: Bool = false) {
        let generation = lifecycle.generation

        Task { @MainActor in
            do {
                let connected = try await menuDevice.connect(
                    at: localURL,
                    register: register,
                    active: active
                )
                guard lifecycle.generation == generation, lifecycle.phase.canAccessServer else { return }

                needsRegistration = !connected
                guard connected else {
                    setStatus("Menu disconnected · Open Server Settings to reconnect")
                    tailscaleToggleMenuItem?.isEnabled = false
                    return
                }

                refreshIntegrations()
                if configure { configureTailscaleServe() }
                if register { showServerSettings() }
            } catch is CancellationError {
                // A check started by the server becoming ready is already in progress.
            } catch {
                if lifecycle.generation == generation {
                    setStatus("Could not connect to the local server")
                }
            }
        }
    }

    private func checkHealth(completion: @escaping (Bool) -> Void) {
        guard let process = serverProcess else { return }
        let listener = listener
        var request = URLRequest(url: healthURL, cachePolicy: .reloadIgnoringLocalCacheData)
        request.timeoutInterval = 0.8
        URLSession.shared.dataTask(with: request) { _, response, _ in
            let healthy = (response as? HTTPURLResponse)?.statusCode == 200 && listener.isListening(process)
            DispatchQueue.main.async { [weak self] in
                guard self?.serverProcess === process, process.isRunning else { return }
                completion(healthy)
            }
        }.resume()
    }

    private func loadServerSettings(
        completion: @escaping (Result<ServerSettings, Error>) -> Void
    ) {
        var request = URLRequest(url: settingsURL)
        request.timeoutInterval = 2
        menuDevice.session.dataTask(with: request) { data, response, error in
            let result = Result {
                if let error {
                    throw error
                }
                guard
                    let response = response as? HTTPURLResponse,
                    response.statusCode == 200,
                    let data
                else {
                    throw ServerAPIError.invalidResponse
                }
                return try JSONDecoder().decode(ServerSettings.self, from: data)
            }
            DispatchQueue.main.async {
                completion(result)
            }
        }.resume()
    }

    private func saveServerName(
        _ name: String,
        completion: @escaping (Result<ServerSettings, Error>) -> Void
    ) {
        var request = URLRequest(url: settingsURL)
        request.httpMethod = "PATCH"
        request.timeoutInterval = 2
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")

        do {
            request.httpBody = try JSONEncoder().encode(UpdateServerSettingsRequest(name: name))
        } catch {
            completion(.failure(error))
            return
        }

        menuDevice.session.dataTask(with: request) { data, response, error in
            let result = Result {
                if let error {
                    throw error
                }
                guard let response = response as? HTTPURLResponse, let data else {
                    throw ServerAPIError.invalidResponse
                }
                guard response.statusCode == 200 else {
                    let message = serverErrorMessage(data) ?? "Caffold rejected the server name."
                    throw ServerAPIError.requestFailed(message)
                }
                return try JSONDecoder().decode(ServerSettings.self, from: data)
            }
            DispatchQueue.main.async {
                completion(result)
            }
        }.resume()
    }

    private func promptForServerSettings(currentName: String) {
        let generation = lifecycle.generation
        NSApp.activate(ignoringOtherApps: true)
        let form = ServerSettingsView(name: currentName, preferences: preferences)
        let alert = NSAlert()
        alert.messageText = "Server Settings"
        alert.accessoryView = form
        alert.addButton(withTitle: "Apply")
        alert.addButton(withTitle: "Cancel")

        guard alert.runModal() == .alertFirstButtonReturn,
              lifecycle.generation == generation, lifecycle.phase.canAccessServer else { return }

        let name = form.name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else {
            presentError("Server name cannot be empty", detail: "Enter a name and try again.")
            return
        }
        guard let port = form.port, (1 ... 65_535).contains(port) else {
            presentError("Port is invalid", detail: "Enter a port from 1 through 65535.")
            return
        }

        let nextPreferences = ServerRuntimePreferences(
            bindMode: form.bindMode,
            port: port,
            autoStartTailscaleServe: form.autoStartTailscaleServe
        )
        let runtimeChanged = nextPreferences.bindMode != preferences.bindMode
            || nextPreferences.port != preferences.port

        if runtimeChanged, case .external = lifecycle.phase {
            presentError("Restart Server first", detail: "The app must manage the server to change its address.")
            return
        }

        setStatus("Applying server settings...")
        saveServerName(name) { [weak self] result in
            guard let self, self.lifecycle.generation == generation, self.lifecycle.phase.canAccessServer else { return }
            switch result {
            case .success:
                if runtimeChanged, self.lastTailscaleStatus?.serveEnabled == true {
                    self.configureTailscaleAfterRestart = true
                    self.disableTailscaleServe { [weak self] disabled in
                        guard let self else { return }
                        guard disabled else {
                            self.configureTailscaleAfterRestart = false
                            self.renderServerPhase()
                            self.presentError(
                                "Server runtime settings were not changed",
                                detail: "Caffold could not disable its current Tailscale Serve mapping before changing the server address. Retry after checking Tailscale."
                            )
                            return
                        }
                        self.applySavedServerPreferences(
                            nextPreferences,
                            runtimeChanged: runtimeChanged
                        )
                    }
                } else {
                    self.applySavedServerPreferences(
                        nextPreferences,
                        runtimeChanged: runtimeChanged
                    )
                }
            case let .failure(error):
                self.setStatus("Server settings update failed")
                self.presentError(
                    "Server settings could not be updated",
                    detail: error.localizedDescription
                )
            }
        }
    }

    private func applySavedServerPreferences(
        _ nextPreferences: ServerRuntimePreferences,
        runtimeChanged: Bool
    ) {
        preferences = nextPreferences
        preferences.save()
        if runtimeChanged {
            restartServerProcess()
            return
        }
        if preferences.autoStartTailscaleServe,
           lastTailscaleStatus?.serveEnabled != true
        {
            configureTailscaleServe()
        }
        refreshSystemStatus()
    }

    private func restartServerProcess() {
        if case .stopped = lifecycle.phase {
            if apply(.startRequested) { inspectPort() }
        } else {
            stopServerProcess(restart: true)
        }
    }

    private func stopServerProcess(restart: Bool) {
        let action = restart ? "Restart Server" : "Stop Server"
        let event = restart ? ServerEvent.restartRequested : .stopRequested
        if case let .external(target) = lifecycle.phase {
            let alert = NSAlert()
            alert.messageText = restart ? "Restart the external Caffold server?" : "Stop the external Caffold server?"
            alert.informativeText = restart
                ? "Open terminals will close. This app will manage the new server."
                : "Open terminals will close. You can start the server again from the menu bar."
            alert.addButton(withTitle: action)
            alert.addButton(withTitle: "Cancel")
            guard alert.runModal() == .alertFirstButtonReturn,
                  lifecycle.phase == .external(target), apply(event) else { return }
            inspectPort(stopping: target)
            return
        }

        let needsCapture = restart || lifecycle.phase == .notResponding
        guard let serverProcess, serverProcess.isRunning, apply(event) else { return }
        let diagnostics = serverDiagnostics
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            if let capture = diagnostics?.captureBeforeStopping(
                reason: "\(action) requested", requireCapture: needsCapture
            ) {
                DispatchQueue.main.async { self?.appendLog(capture.description) }
            }
            let outcome = terminateOwnedProcess(serverProcess)
            DispatchQueue.main.async {
                guard let self else { return }
                self.appendLog("Owned server \(outcome.description) during \(action).")
                if outcome == .timedOut {
                    guard self.serverProcess === serverProcess else { return }
                    self.startDiagnostics(for: serverProcess)
                    self.apply(.terminationTimedOut)
                    self.presentError(
                        "Caffold could not stop the server",
                        detail: "The owned server process did not stop after its shutdown deadline. Review \(self.logURL.path)."
                    )
                }
            }
        }
    }

    private func configureTailscaleServe() {
        tailscaleStatusMenuItem?.title = "Tailscale · Configuring Serve..."
        tailscaleToggleMenuItem?.isEnabled = false

        let generation = lifecycle.generation
        updateTailscaleServe(
            url: tailscaleServeURL,
            enabled: true,
            session: menuDevice.session
        ) { [weak self] result in
            guard let self, self.lifecycle.generation == generation,
                  self.lifecycle.phase.canAccessServer else { return }

            switch result {
            case let .success(status):
                self.applyTailscaleStatus(status)
            case let .failure(error):
                self.appendLog("Failed to start Tailscale Serve: \(error.localizedDescription)")
                self.refreshSystemStatus()
            }
        }
    }

    private func disableTailscaleServe(completion: ((Bool) -> Void)? = nil) {
        tailscaleStatusMenuItem?.title = "Tailscale · Turning Serve off..."
        tailscaleToggleMenuItem?.isEnabled = false

        let generation = lifecycle.generation
        updateTailscaleServe(
            url: tailscaleServeURL,
            enabled: false,
            session: menuDevice.session
        ) { [weak self] result in
            guard let self, self.lifecycle.generation == generation,
                  self.lifecycle.phase.canAccessServer else { return }

            switch result {
            case let .success(status):
                self.applyTailscaleStatus(status)
                completion?(status.state == .serveOff && !status.serveEnabled)
            case let .failure(error):
                self.appendLog("Failed to disable Tailscale Serve: \(error.localizedDescription)")
                self.refreshSystemStatus()
                completion?(false)
            }
        }
    }

    private func appendLog(_ message: String) {
        guard let data = "[CaffoldServer] \(message)\n".data(using: .utf8) else { return }
        do {
            try logHandle?.write(contentsOf: data)
        } catch {
            // There is no secondary log destination if the app log itself fails.
        }
    }

    private func presentError(_ message: String, detail: String) {
        DispatchQueue.main.async {
            NSApp.activate(ignoringOtherApps: true)
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = message
            alert.informativeText = detail
            alert.addButton(withTitle: "OK")
            alert.runModal()
        }
    }

    @objc private func openCaffold() {
        guard lifecycle.phase.canAccessServer else { return }
        NSWorkspace.shared.open(localURL)
    }

    @objc private func openAgentSettings(_ sender: NSMenuItem) {
        guard lifecycle.phase.canAccessServer, let provider = sender.representedObject as? String else { return }
        NSWorkspace.shared.open(localURL.appendingPathComponent("settings/\(provider)"))
    }

    @objc private func showLogs() {
        try? FileManager.default.createDirectory(
            at: logDirectory,
            withIntermediateDirectories: true
        )
        NSWorkspace.shared.open(logDirectory)
    }

    @objc private func showServerSettings() {
        guard lifecycle.phase.canAccessServer else { return }

        if needsRegistration {
            let alert = NSAlert()
            alert.messageText = "Reconnect Caffold Server?"
            alert.informativeText = "Register this menu bar app as a device to manage the server again."
            alert.addButton(withTitle: "Reconnect")
            alert.addButton(withTitle: "Cancel")

            if alert.runModal() == .alertFirstButtonReturn {
                connectMenu(active: true, register: true)
            }
            return
        }

        let generation = lifecycle.generation
        setStatus("Loading server settings...")
        loadServerSettings { [weak self] result in
            guard let self, self.lifecycle.generation == generation, self.lifecycle.phase.canAccessServer else { return }
            switch result {
            case let .success(settings):
                self.promptForServerSettings(currentName: settings.name)
            case let .failure(error):
                self.setStatus("Server settings are unavailable")
                self.presentError(
                    "Server settings could not be loaded",
                    detail: error.localizedDescription
                )
            }
        }
    }

    @objc private func stopServer() {
        stopServerProcess(restart: false)
    }

    @objc private func restartServer() {
        restartServerProcess()
    }

    @objc private func checkForUpdates() {
        updater?.handleMenuAction()
    }

    @objc private func toggleTailscaleServe() {
        guard lifecycle.phase.canAccessServer else { return }
        if lastTailscaleStatus?.serveEnabled == true {
            disableTailscaleServe()
        } else {
            configureTailscaleServe()
        }
    }

    @objc private func openTailnetURL() {
        guard let url = lastTailscaleStatus?.tailnetURL else { return }
        NSWorkspace.shared.open(url)
    }

    @objc private func showAbout() {
        NSApp.activate(ignoringOtherApps: true)
        // CFBundleVersion is a build time that only LaunchServices reads, so the
        // panel identifies this build by its source commit instead.
        let buildCommit = Bundle.main.object(
            forInfoDictionaryKey: "CaffoldBuildCommit"
        ) as? String
        var options: [NSApplication.AboutPanelOptionKey: Any] = [
            .version: buildCommit ?? ""
        ]

        let buildTimestamp = Bundle.main.object(
            forInfoDictionaryKey: "CaffoldBuildTimestamp"
        ) as? String
        if let buildTimestamp, !buildTimestamp.isEmpty {
            let paragraphStyle = NSMutableParagraphStyle()
            paragraphStyle.alignment = .center
            let updateStatus = updater?.aboutStatusText.map { "\n\($0)" } ?? ""
            options[.credits] = NSAttributedString(
                string: "Built \(buildTimestamp)\(updateStatus)",
                attributes: [
                    .font: NSFont.systemFont(ofSize: NSFont.smallSystemFontSize),
                    .foregroundColor: NSColor.secondaryLabelColor,
                    .paragraphStyle: paragraphStyle,
                ]
            )
        }

        NSApp.orderFrontStandardAboutPanel(options: options)
    }

    @objc private func quit() {
        NSApp.terminate(nil)
    }
}

private final class ServerSettingsView: NSView {
    private let nameField: NSTextField
    private let bindModeControl: NSPopUpButton
    private let portField: NSTextField
    private let autoStartTailscaleControl: NSButton

    var name: String {
        nameField.stringValue
    }

    var bindMode: ServerBindMode {
        bindModeControl.indexOfSelectedItem == 1 ? .lan : .local
    }

    var port: Int? {
        Int(portField.stringValue)
    }

    var autoStartTailscaleServe: Bool {
        autoStartTailscaleControl.state == .on
    }

    init(name: String, preferences: ServerRuntimePreferences) {
        nameField = NSTextField(string: name)
        bindModeControl = NSPopUpButton(frame: .zero, pullsDown: false)
        portField = NSTextField(string: String(preferences.port))
        autoStartTailscaleControl = NSButton(
            checkboxWithTitle: "Start Tailscale Serve automatically",
            target: nil,
            action: nil
        )
        super.init(frame: NSRect(x: 0, y: 0, width: 360, height: 292))

        nameField.placeholderString = "Caffold - Mac Studio"
        bindModeControl.addItems(withTitles: ["Local only (127.0.0.1)", "LAN (0.0.0.0)"])
        bindModeControl.selectItem(at: preferences.bindMode == .lan ? 1 : 0)
        autoStartTailscaleControl.state = preferences.autoStartTailscaleServe ? .on : .off

        let portFormatter = NumberFormatter()
        portFormatter.numberStyle = .none
        portFormatter.minimum = 1
        portFormatter.maximum = 65_535
        portFormatter.allowsFloats = false
        portField.formatter = portFormatter

        let nameHelp = Self.helpLabel(
            "Used as the name for new web app installations. Existing installations keep their current name until reinstalled."
        )
        let networkHelp = Self.helpLabel(
            "Changing Listen or Port may restart the managed server."
        )
        let grid = NSGridView(views: [
            [Self.sectionLabel("Identity"), NSView()],
            [NSTextField(labelWithString: "Name"), nameField],
            [NSTextField(labelWithString: ""), nameHelp],
            [Self.sectionLabel("Network"), NSView()],
            [NSTextField(labelWithString: "Listen"), bindModeControl],
            [NSTextField(labelWithString: "Port"), portField],
            [NSTextField(labelWithString: ""), networkHelp],
            [Self.sectionLabel("Remote Access"), NSView()],
            [NSTextField(labelWithString: ""), autoStartTailscaleControl],
        ])
        grid.translatesAutoresizingMaskIntoConstraints = false
        grid.columnSpacing = 12
        grid.rowSpacing = 4
        grid.column(at: 0).width = 72
        grid.column(at: 0).xPlacement = .trailing
        grid.column(at: 1).xPlacement = .fill
        for rowIndex in [0, 3, 7] {
            grid.mergeCells(
                inHorizontalRange: NSRange(location: 0, length: 2),
                verticalRange: NSRange(location: rowIndex, length: 1)
            )
            grid.cell(atColumnIndex: 0, rowIndex: rowIndex).xPlacement = .leading
            grid.row(at: rowIndex).bottomPadding = 2
        }
        grid.row(at: 3).topPadding = 6
        grid.row(at: 7).topPadding = 6
        grid.row(at: 2).height = 56
        grid.row(at: 6).height = 36
        addSubview(grid)

        NSLayoutConstraint.activate([
            grid.leadingAnchor.constraint(equalTo: leadingAnchor),
            grid.trailingAnchor.constraint(equalTo: trailingAnchor),
            grid.topAnchor.constraint(equalTo: topAnchor),
            grid.bottomAnchor.constraint(lessThanOrEqualTo: bottomAnchor),
        ])
    }

    private static func sectionLabel(_ title: String) -> NSTextField {
        let label = NSTextField(labelWithString: title)
        label.font = .systemFont(ofSize: NSFont.systemFontSize, weight: .semibold)
        return label
    }

    private static func helpLabel(_ text: String) -> NSTextField {
        let label = NSTextField(wrappingLabelWithString: text)
        label.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        label.textColor = .secondaryLabelColor
        label.maximumNumberOfLines = 0
        label.preferredMaxLayoutWidth = 264
        label.setContentCompressionResistancePriority(.required, for: .vertical)
        return label
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }
}

enum ServerAPIError: LocalizedError {
    case invalidResponse
    case requestFailed(String)

    var errorDescription: String? {
        switch self {
        case .invalidResponse:
            return "Caffold returned an invalid response."
        case let .requestFailed(message):
            return message
        }
    }
}

private func serverErrorMessage(_ data: Data) -> String? {
    guard
        let payload = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let error = payload["error"] as? [String: Any],
        let message = error["message"] as? String
    else {
        return nil
    }
    return message
}

@main
private enum CaffoldServerApplication {
    static func main() {
        let application = NSApplication.shared
        let server = CaffoldServer()
        application.delegate = server
        application.run()
    }
}
