import Foundation
import Testing
@testable import LilaCode

@MainActor
struct CoreDaemonTests {
    @Test(arguments: ["legacy", "busy", "unauthorized"])
    func existingCoreStaysAvailable(mode: String) async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [DaemonProtocol.self]
        config.httpAdditionalHeaders = ["X-Scenario": mode]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let result = await CoreDaemon.ensureRunning(token: "fixture", session: session)
        if mode == "unauthorized" {
            if case .success = result { Issue.record("Unauthenticated workspace was accepted") }
        } else {
            #expect(try result.get() == "running")
        }
    }
}

nonisolated private final class DaemonProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        let mode = request.value(forHTTPHeaderField: "X-Scenario")
        guard let url = request.url else { return }
        var code = 200
        var body = "{}"
        switch url.path {
        case "/health":
            let tasks = mode == "busy" ? #","active_tasks":1"# : ""
            body = """
            {"status":"ok","version":"0.3.0","latest_seq":259,"active_workers":2,
             "execution_options":true,"single_use_approval":true,"idempotent_send":true,
             "briefing":true,"active_work":true,"paged_transcript":true,"started_at_unix":1\(tasks)}
            """
        case "/v1/workspace":
            if mode == "unauthorized" || request.value(forHTTPHeaderField: "Authorization") != "Bearer fixture" {
                code = 401
            }
        default:
            Issue.record("Unexpected request \(url.path) for \(mode ?? "missing scenario")")
            code = 404
            body = "404 page not found"
        }
        guard let response = HTTPURLResponse(url: url, statusCode: code, httpVersion: nil, headerFields: nil) else { return }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}
