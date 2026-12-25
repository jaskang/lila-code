import Foundation

/// Causal snapshot reconciler (inspired by Alma's ThreadLedger / PM-011):
/// Prevents stale HTTP snapshots from wiping or truncating live WebSocket streamed messages
/// or optimistic user messages while never merging across tool/turn boundaries.
public struct RoomLedger: Sendable {
    private var liveWrites: [String: Date] = [:]
    private var tombstones: Set<String> = []

    public init() {}

    public mutating func reset() {
        liveWrites.removeAll(keepingCapacity: true)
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
                   let writtenAt, writtenAt > requestedAt,
                   entry.text.count > merged[existingIdx].text.count {
                    merged[existingIdx].text = entry.text
                }
                continue
            }

            // Case 2: Optimistic user bubble — drop once the server snapshot includes a matching user
            // message (by clientMessageID or text near the same seq); otherwise preserve if sent at/after requestedAt.
            if entry.id.hasPrefix("optimistic-") {
                let serverHasMatchingUser = merged.contains { s in
                    guard s.role == "user" else { return false }
                    if let cid = entry.metadata?.clientMessageID, !cid.isEmpty, s.metadata?.clientMessageID == cid {
                        return true
                    }
                    return s.text == entry.text && s.seq >= max(1, entry.seq - 2)
                }
                if serverHasMatchingUser {
                    continue
                }
                if let writtenAt, writtenAt >= requestedAt {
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
               merged[tailIdx].seq <= entry.seq,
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
                if lhs.element.seq != rhs.element.seq {
                    return lhs.element.seq < rhs.element.seq
                }
                return lhs.offset < rhs.offset
            }
            .map(\.element)
    }
}
