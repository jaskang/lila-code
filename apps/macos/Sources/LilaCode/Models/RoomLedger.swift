import Foundation

/// Causal snapshot reconciler (inspired by Alma's ThreadLedger / PM-011):
/// Prevents stale HTTP snapshots from wiping or truncating live WebSocket streamed messages
/// or optimistic user messages while never merging across tool/turn boundaries.
public struct RoomLedger: Sendable {
    private var liveWrites: [String: Date] = [:]
    private var tombstones: Set<String> = []
    private var closedTurns: [String: Int64] = [:]

    mutating func closeTurn(workerID: String, seq: Int64) {
        closedTurns[workerID] = max(seq, closedTurns[workerID] ?? 0)
    }

    public init() {}

    public mutating func reset() {
        liveWrites.removeAll(keepingCapacity: true)
        closedTurns.removeAll(keepingCapacity: true)
        tombstones.removeAll(keepingCapacity: true)
    }

    public mutating func markLiveWrite(id: String, at now: Date = Date()) {
        tombstones.remove(id)
        liveWrites[id] = now
    }

    public mutating func addTombstone(id: String) {
        liveWrites.removeValue(forKey: id)
        tombstones.insert(id)
    }

    /// Mirror Core's per-worker prose segments. Another worker's message does not end this one.
    mutating func append(_ delta: TranscriptEntry, to entries: inout [TranscriptEntry]) {
        if let index = entries.lastIndex(where: {
            $0.workerID == delta.workerID || $0.role == "user" || $0.entryKind == "turn_page"
        }), entries[index].seq > (closedTurns[delta.workerID ?? ""] ?? 0),
           entries[index].role == "assistant", entries[index].isThought == delta.isThought,
           !entries[index].isTool, !entries[index].isError {
            guard delta.seq > entries[index].seq else { return }
            markLiveWrite(id: entries[index].id)
            entries[index].text += delta.text
            entries[index].seq = delta.seq
        } else {
            markLiveWrite(id: delta.id)
            entries.append(delta)
        }
    }

    /// Merges a server transcript snapshot (fetched starting at `requestedAt`) against the live
    /// in-memory `current` transcript without ever losing newer live writes or clobbering prior segments.
    public func reconcile(
        current: [TranscriptEntry],
        snapshot: [TranscriptEntry],
        requestedAt: Date
    ) -> [TranscriptEntry] {
        var merged = snapshot.filter { !tombstones.contains($0.id) }
        let maxSnapshotSeq = merged.map(\.seq).max() ?? 0
        var indexByID: [String: Int] = [:]
        for (idx, item) in merged.enumerated() {
            indexByID[item.id] = idx
        }

        for entry in current {
            if tombstones.contains(entry.id) {
                continue
            }

            let writtenAt = liveWrites[entry.id]

            // Case 1: Same ID already exists in snapshot (Go ListTranscript preserves first delta ID).
            // Never let a stale snapshot fetched before a newer live write truncate the streamed text.
            if let existingIdx = indexByID[entry.id] {
                if entry.role == "assistant", !entry.isTool, !entry.isError,
                   entry.seq > merged[existingIdx].seq ||
                   (entry.seq == merged[existingIdx].seq && (writtenAt ?? .distantPast) > requestedAt &&
                    entry.text.utf8.count > merged[existingIdx].text.utf8.count) {
                    merged[existingIdx] = entry
                }
                continue
            }

            // Even a newer snapshot may have started while attachments were uploading.
            if entry.id.hasPrefix("optimistic-") {
                let matched = merged.contains { item in
                    guard item.role == "user" else { return false }
                    if let id = entry.metadata?.clientMessageID { return item.metadata?.clientMessageID == id }
                    return item.text == entry.text && item.seq >= entry.seq - 2
                }
                if !matched {
                    indexByID[entry.id] = merged.count
                    merged.append(entry)
                }
                continue
            }

            // Case 3: New live WS entry beyond snapshot seq or written after snapshot fetch started.
            let isNewerThanSnapshot = entry.seq > maxSnapshotSeq || (writtenAt != nil && writtenAt! > requestedAt)
            guard isNewerThanSnapshot else { continue }

            // Only upgrade the IMMEDIATELY ADJACENT tail entry if it is the exact same assistant prose run
            // (never skip backward over tool/user/error/turn_page entries!).
            if entry.role == "assistant", !entry.isTool, !entry.isError,
               let tailIdx = merged.indices.last,
               merged[tailIdx].role == "assistant",
               !merged[tailIdx].isTool,
               !merged[tailIdx].isError,
               merged[tailIdx].workerID == entry.workerID,
               merged[tailIdx].isThought == entry.isThought,
               merged[tailIdx].firstSeq == entry.firstSeq,
               entry.text.hasPrefix(merged[tailIdx].text) {
                if entry.text.count > merged[tailIdx].text.count {
                    merged[tailIdx].text = entry.text
                }
                indexByID[entry.id] = tailIdx
                continue
            }

            indexByID[entry.id] = merged.count
            merged.append(entry)
        }

        // Preserve stable seq ordering
        return merged.enumerated()
            .sorted { lhs, rhs in
                if lhs.element.firstSeq != rhs.element.firstSeq {
                    return lhs.element.firstSeq < rhs.element.firstSeq
                }
                return lhs.offset < rhs.offset
            }
            .map(\.element)
    }
}

extension TranscriptPage {
    /// A reconnect may skip more than one page. Only an overlapping stable ID
    /// proves the two windows touch, since event sequences span all rooms.
    @MainActor
    func backfilled(through anchor: String?, previous: (Int64) async throws -> TranscriptPage) async throws -> TranscriptPage {
        guard let anchor else { return self }
        var page = self
        var pages = [entries]
        while page.hasMore && !page.entries.contains(where: { $0.id == anchor }) {
            let older = try await previous(page.oldestSeq)
            guard older.oldestSeq > 0, older.oldestSeq < page.oldestSeq else {
                throw CoreClientError(message: "历史消息分页游标未前进，请重试")
            }
            pages.append(older.entries)
            page = older
        }
        return TranscriptPage(entries: pages.reversed().flatMap { $0 }, hasMore: page.hasMore,
                              oldestSeq: page.oldestSeq, totalCount: totalCount)
    }
}
