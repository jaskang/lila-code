import SwiftUI

/// Compact verifiable delivery receipt & Active Work detail view shared between
/// the Chat header popover and Project Settings (`记忆` tab).
public struct ActiveWorkDetailBody: View {
    @Environment(AppStore.self) private var store
    public let work: ActiveWorkState

    public init(work: ActiveWorkState) {
        self.work = work
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let label = ["failed": "任务失败", "interrupted": "任务已中断", "stopped": "任务已停止",
                            "in_progress": "进行中", "unverified": "尚未验证", "completed": "任务完成"][work.status] {
                Text(label).font(.system(size: 12, weight: .medium))
                    .foregroundStyle(work.status == "failed" ? Radix.red11.color : Radix.textSecondary.color)
            }
            if !work.originalRequest.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    Text("原始目标")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                    Text(work.originalRequest)
                        .font(.system(size: 12.5))
                        .foregroundStyle(Radix.textPrimary.color)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if let waiting = work.waitingOn, !waiting.isEmpty {
                HStack(spacing: 6) {
                    Circle().fill(Radix.amber9.color).frame(width: 6, height: 6)
                    Text("等待你决定 · \(waiting)")
                        .font(.system(size: 12))
                        .foregroundStyle(Radix.amber11.color)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            if let receipts = work.receipts, !receipts.isEmpty {
                VStack(alignment: .leading, spacing: 5) {
                    let failed = receipts.filter { $0.status == .failed }
                    let pending = receipts.filter { $0.status == .unknown }.count
                    Text("\(receipts.count) 项验证 · \(failed.count) 项失败" + (pending == 0 ? "" : " · \(pending) 项待验证"))
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                    ForEach(Array((failed + receipts.filter { $0.status != .failed }).enumerated()), id: \.offset) { _, receipt in
                        HStack(alignment: .top, spacing: 7) {
                            receiptBadge(for: receipt.status)
                                .frame(width: 14, alignment: .center)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(receipt.label)
                                    .font(.system(size: 12))
                                    .foregroundStyle(receipt.status == .failed ? Radix.red11.color : Radix.textPrimary.color)
                                    .fixedSize(horizontal: false, vertical: true)
                                if let detail = receipt.detail, !detail.isEmpty {
                                    if let entry = store.transcript.last(where: { $0.toolCallID == detail }) {
                                        Button("查看原始步骤") { store.revealMessage(entry.id) }.buttonStyle(.lilaQuiet)
                                        if receipt.status == .failed, let output = entry.toolDetail {
                                            Text(output).lineLimit(2).textSelection(.enabled)
                                        }
                                    }
                                    DisclosureGroup("技术详情") {
                                        Text(detail).font(.caption.monospaced()).textSelection(.enabled)
                                    }.disclosureGroupStyle(LilaDisclosureStyle()).font(.caption)
                                }
                            }
                        }
                    }
                }
            }

            if let done = work.done, !done.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("已完成")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                    ForEach(Array(done.suffix(4).enumerated()), id: \.offset) { _, line in
                        Text("· \(line)")
                            .font(.system(size: 12))
                            .foregroundStyle(Radix.textSecondary.color)
                            .lineLimit(2)
                    }
                }
            }

            if let next = work.nextAction, !next.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    Text("建议下一步")
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Radix.textSecondary.color)
                    Text(next)
                        .font(.system(size: 12))
                        .foregroundStyle(Radix.amber11.color)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    @ViewBuilder
    private func receiptBadge(for status: ReceiptStatus) -> some View {
        switch status {
        case .verified:
            Text("✓")
                .font(.system(size: 11.5, weight: .bold, design: .monospaced))
                .foregroundStyle(Radix.jade11.color)
        case .failed:
            Text("!")
                .font(.system(size: 11.5, weight: .bold, design: .monospaced))
                .foregroundStyle(Radix.red11.color)
        case .unknown:
            Text("?")
                .font(.system(size: 11.5, weight: .bold, design: .monospaced))
                .foregroundStyle(Radix.amber11.color)
        }
    }
}

public struct ActiveWorkPopoverContent: View {
    public let work: ActiveWorkState
    @Environment(AppStore.self) private var store

    public init(work: ActiveWorkState) {
        self.work = work
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("当前任务")
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(Radix.textPrimary.color)
                Spacer()
                Button("清除") {
                    Task { await store.clearActiveWork() }
                }
                .font(.system(size: 11.5))
                .foregroundStyle(Radix.textSecondary.color)
                .buttonStyle(.plain)
                .disabled(store.isBusy || !store.pendingRoomGates.isEmpty)
            }

            Divider()

            ScrollView(.vertical, showsIndicators: false) {
                ActiveWorkDetailBody(work: work)
            }
            .frame(maxHeight: 320)
        }
        .padding(14)
        .frame(width: 310)
    }
}
