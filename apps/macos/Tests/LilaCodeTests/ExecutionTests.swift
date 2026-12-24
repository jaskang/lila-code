import Foundation
import Testing
@testable import LilaCode

@MainActor
struct ExecutionTests {
    @Test func oneShotOptionsAndEngineCompatibility() {
        var config = ExecutionOptions()
        config.runtime = .codex
        config.model = "test-model"
        config.effort = "high"
        config.tier = "fast"
        config.skill = "swift"
        config.topic = "feature"
        config.action = "fork"
        let other = config.forMember("Antigravity")
        #expect(other.runtime == .agy)
        #expect(other.model.isEmpty && other.effort.isEmpty && other.skill.isEmpty && other.tier.isEmpty)
        config.finishSend()
        #expect(config.topic == "feature")
        #expect(config.action.isEmpty && config.skill.isEmpty)
        #expect(config.model == "test-model" && config.effort == "high")
    }

    @Test func modelAndExecutionStatusDecode() throws {
        let decoder = JSONDecoder()
        let config = try decoder.decode(LocalAgentModel.self, from: Data(#"{"id":"abc","display_name":"Test","is_default":true,"supported_efforts":["high"],"service_tiers":["fast"]}"#.utf8))
        #expect(config.serviceTiers == ["fast"] && config.isDefault == true)
        let progress = try decoder.decode(RelayProgress.self, from: Data(#"{"member_name":"Codex","runtime":"codex","model":"test-model","stage":"修复与复验","service_tier":"default","effort":"high"}"#.utf8))
        #expect(progress.runtime == .codex && progress.stage == "修复与复验" && progress.effort == "high" && progress.serviceTier == "default")
    }

    @Test func questionMetadataRetainsIndependentOptions() throws {
        let json = #"{"id":"g","room_id":"r","kind":"permission_approval","status":"pending","options":[],"title":"确认","summary":"","artifact_refs":[],"version":1,"metadata":{"method":"item/tool/requestUserInput","questions":[{"id":"a","question":"选项","options":[{"label":"A"}]},{"id":"b","question":"输入","isSecret":true}]}}"#
        let gate = try JSONDecoder().decode(HumanGate.self, from: Data(json.utf8))
        #expect(gate.metadata?.questions?.first?.options?.first?.label == "A")
        #expect(gate.metadata?.questions?.last?.isSecret == true)
    }
}
