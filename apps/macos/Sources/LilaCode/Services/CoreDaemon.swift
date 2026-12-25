import AppKit
import Foundation
import OSLog

/// Manages the local Go `lila-core` sidecar daemon, auth token, and native OS actions (folder picker, open in IDE).
public enum CoreDaemon {
    public static let port = 47910
    public static let baseURL = URL(string: "http://127.0.0.1:\(port)")!
    private static let logger = Logger(subsystem: "com.lilacode.app", category: "CoreDaemon")

    public static var dataDir: URL {
        if let env = ProcessInfo.processInfo.environment["LILA_DATA_DIR"], !env.isEmpty {
            return URL(fileURLWithPath: env)
        }
        return FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".lila-code")
    }

    public static func authToken() -> String {
        if let env = ProcessInfo.processInfo.environment["LILA_AUTH_TOKEN"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !env.isEmpty {
            return env
        }
        let tokenURL = dataDir.appendingPathComponent("auth.token")
        if let existing = try? String(contentsOf: tokenURL, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines),
           existing.count >= 16 {
            return existing
        }
        try? FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
        let bytes = (0..<32).map { _ in UInt8.random(in: 0...255) }
        let hex = bytes.map { String(format: "%02x", $0) }.joined()
        try? (hex + "\n").write(to: tokenURL, atomically: true, encoding: .utf8)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tokenURL.path)
        return hex
    }

    public static func ensureRunning(token: String, session: URLSession = .shared) async -> Result<String, Error> {
        let existing: HealthResponse?
        do {
            existing = try await authenticatedHealth(token: token, session: session)
        } catch {
            return .failure(error)
        }
        if let existing, !shouldRestart(existing) {
            return .success("running")
        }

        guard let binURL = locateBinary() else {
            return .failure(NSError(
                domain: "LilaCode",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "未找到 Go lila-core 可执行文件，请在仓库根目录运行 `cd core && go build -o ../bin/lila-core ./cmd/lila-core`"]
            ))
        }

        if let started = existing?.startedAtUnix {
            do {
                let client = CoreClient(baseURL: baseURL, token: token, session: session)
                try await client.shutdownIfIdle(dataDir: dataDir.path, started: started)
                for _ in 0..<40 {
                    if !(await isPortRespondingToHealth(session: session)) { break }
                    try await Task.sleep(for: .milliseconds(100))
                }
                if await isPortRespondingToHealth(session: session) { throw CoreClientError(message: "Core 仍在运行") }
            } catch {
                return .failure(CoreClientError(message: "未停止后台进程。请等现有任务结束后重启当前 Core。\(error.localizedDescription)"))
            }
        }
        try? FileManager.default.createDirectory(at: dataDir, withIntermediateDirectories: true)
        let logURL = dataDir.appendingPathComponent("lila-core-go.log")
        if !FileManager.default.fileExists(atPath: logURL.path) {
            FileManager.default.createFile(atPath: logURL.path, contents: nil)
        }

        let proc = Process()
        proc.executableURL = binURL
        proc.arguments = ["serve", "--bind", "127.0.0.1:\(port)", "--data-dir", dataDir.path]
        var env = ProcessInfo.processInfo.environment
        env["LILA_AUTH_TOKEN"] = token
        proc.environment = env

        if let fh = try? FileHandle(forWritingTo: logURL) {
            _ = try? fh.seekToEnd()
            proc.standardOutput = fh
            proc.standardError = fh
        }
        do {
            try proc.run()
            logger.info("Spawned Go lila-core from \(binURL.path, privacy: .public)")
        } catch {
            return .failure(error)
        }

        for _ in 0..<40 {
            try? await Task.sleep(for: .milliseconds(120))
            if let _ = try? await authenticatedHealth(token: token, session: session) {
                return .success("started")
            }
        }
        return .failure(NSError(
            domain: "LilaCode",
            code: 2,
            userInfo: [NSLocalizedDescriptionKey: "lila-core 启动超时，请查看日志 \(logURL.path)"]
        ))
    }

    /// A reachable Core with bad credentials must never enter the restart path.
    private static func authenticatedHealth(token: String, session: URLSession) async throws -> HealthResponse? {
        var healthRequest = URLRequest(url: baseURL.appendingPathComponent("health"))
        healthRequest.timeoutInterval = 1.5
        guard let (data, response) = try? await session.data(for: healthRequest) else { return nil }
        guard (response as? HTTPURLResponse)?.statusCode == 200,
              let health = try? JSONDecoder().decode(HealthResponse.self, from: data),
              health.status == "ok" else {
            throw CoreClientError(message: "本地端口未返回有效的 Core 状态，请检查正在运行的服务。")
        }
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/workspace"))
        request.timeoutInterval = 1.5
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (_, workspace) = try await session.data(for: request)
        guard let http = workspace as? HTTPURLResponse, http.statusCode == 200 else {
            throw CoreClientError(message: "无法访问本地工作区，请检查 Core 凭证和数据目录。")
        }
        return health
    }

    private static func shouldRestart(_ health: HealthResponse) -> Bool {
        // Older 0.3.0 builds report cached workers but lack the idle-shutdown API.
        // Keep their workspace available during upgrade, even with a newer binary on disk.
        guard health.activeTasks == 0, let startedAt = health.startedAtUnix,
              let binURL = locateBinary(),
              let attrs = try? FileManager.default.attributesOfItem(atPath: binURL.path),
              let modDate = attrs[.modificationDate] as? Date else { return false }
        return Int64(modDate.timeIntervalSince1970) > startedAt + 1
    }

    private static func isPortRespondingToHealth(session: URLSession) async -> Bool {
        var req = URLRequest(url: baseURL.appendingPathComponent("health"))
        req.timeoutInterval = 1.0
        do {
            let (_, resp) = try await session.data(for: req)
            return (resp as? HTTPURLResponse)?.statusCode == 200
        } catch {
            return false
        }
    }

    private static func locateBinary() -> URL? {
        let fm = FileManager.default
        if let env = ProcessInfo.processInfo.environment["LILA_CORE_BIN"], fm.isExecutableFile(atPath: env) {
            return URL(fileURLWithPath: env)
        }
        // Check app bundle Helpers/
        if let helper = Bundle.main.url(forAuxiliaryExecutable: "lila-core"), fm.isExecutableFile(atPath: helper.path) {
            return helper
        }
        // Walk upward from executable and CWD to find repo `bin/lila-core`
        var roots: [URL] = [
            URL(fileURLWithPath: fm.currentDirectoryPath),
            Bundle.main.bundleURL,
        ]
        if let exe = Bundle.main.executableURL {
            roots.append(exe.deletingLastPathComponent())
        }
        for start in roots {
            var dir = start
            for _ in 0..<8 {
                let candidate = dir.appendingPathComponent("bin/lila-core")
                if fm.isExecutableFile(atPath: candidate.path) {
                    return candidate
                }
                let parent = dir.deletingLastPathComponent()
                if parent.path == dir.path { break }
                dir = parent
            }
        }
        return nil
    }

    // MARK: - Native macOS Helpers

    public static func pickFolder() -> String? {
        let panel = NSOpenPanel()
        panel.title = "选择要关联的本地项目目录"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = true
        return panel.runModal() == .OK ? panel.url?.path : nil
    }

    public static func openInIDE(path: String, preferred: String = "auto") {
        let targetURL = URL(fileURLWithPath: path)
        let candidates: [(key: String, app: String)] = [
            ("zed", "Zed"),
            ("cursor", "Cursor"),
            ("vscode", "Visual Studio Code"),
        ]

        let ordered: [(key: String, app: String)]
        if preferred != "auto", let idx = candidates.firstIndex(where: { $0.key == preferred }) {
            var copy = candidates
            let picked = copy.remove(at: idx)
            ordered = [picked] + copy
        } else {
            ordered = candidates
        }

        for item in ordered {
            if let appURL = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID(for: item.key)) {
                let cfg = NSWorkspace.OpenConfiguration()
                NSWorkspace.shared.open([targetURL], withApplicationAt: appURL, configuration: cfg)
                return
            }
        }
        NSWorkspace.shared.open(targetURL)
    }

    private static func bundleID(for ide: String) -> String {
        switch ide {
        case "zed": "dev.zed.Zed"
        case "cursor": "com.todesktop.230313mzl4w4u92"
        case "vscode": "com.microsoft.VSCode"
        default: ""
        }
    }
}
