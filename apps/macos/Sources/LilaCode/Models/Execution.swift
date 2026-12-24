import Foundation

struct ExecutionOptions: Equatable, Sendable {
    var member = "Lila"
    var runtime: RuntimeKind?
    var model = ""
    var effort = ""
    var tier = ""
    var topic = ""
    var source = ""
    var action = ""
    var workflow = ""
    var skill = ""

    func forMember(_ member: String) -> Self {
        var value = self
        let engine: RuntimeKind? = workflow != "" || member == "Codex" ? .codex :
            member == "Antigravity" ? .agy : runtime
        if engine != runtime { value.select(engine) }
        return value
    }

    mutating func select(_ engine: RuntimeKind?) {
        runtime = engine
        model = ""
        effort = ""
        tier = ""
        skill = ""
    }

    mutating func finishSend() {
        action = ""
        source = ""
        workflow = ""
        skill = ""
    }
}

struct TaskThread: Decodable, Sendable, Equatable {
    let Topic, Member, Model, Runtime: String
    let Used, Window: Int
}

struct ContextUsage: Decodable, Sendable {
    let used, window: Int
}

struct ToolCatalog: Decodable, Sendable {
    struct Skill: Decodable, Sendable {
        let Name, Description, Path: String
    }
    struct Server: Decodable, Sendable {
        let Name, AuthStatus, ToolsError: String
        let Tools: [String]
    }
    let Skills: [Skill]
    let Servers: [Server]
}

public struct GateForm: Codable, Sendable, Equatable {
    struct Question: Codable, Sendable, Equatable, Identifiable {
        struct Option: Codable, Sendable, Equatable {
            let label: String
            let description: String?
        }
        let id, question: String
        let isSecret: Bool?
        let options: [Option]?
    }
    let method, mode: String?
    let questions: [Question]?
}
