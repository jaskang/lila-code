import ImageIO
import Foundation
import UniformTypeIdentifiers

extension UserMessageMeta {
    func imageSource(at index: Int) -> MessageImageSource? {
        guard let names = attachmentNames, names.indices.contains(index),
              UTType(filenameExtension: (names[index] as NSString).pathExtension)?.conforms(to: .image) == true
        else { return nil }

        // Keep the same thumbnail when the optimistic bubble becomes a stored message.
        let key = clientMessageID.map { "draft:\($0):\(index)" }
        if let attachments, attachments.indices.contains(index), let id = UUID(uuidString: attachments[index]) {
            return MessageImageSource(location: .uploaded(id), cacheID: key ?? id.uuidString)
        }
        guard localAttachmentFiles.indices.contains(index), let key else { return nil }
        return MessageImageSource(location: .local(localAttachmentFiles[index]), cacheID: key)
    }
}

struct MessageImageSource: Hashable, Sendable {
    enum Location: Hashable, Sendable {
        case local(URL)
        case uploaded(UUID)
    }

    let location: Location
    let cacheID: String
    var cacheKey: NSString { cacheID as NSString }

    @concurrent
    func decode(client: CoreClient?, maxPixelSize: Int) async throws -> CGImage? {
        let data: Data
        switch location {
        case .local(let url):
            guard url.isFileURL, let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                  (1...15 * 1024 * 1024).contains(size) else { return nil }
            data = try Data(contentsOf: url, options: .mappedIfSafe)
        case .uploaded(let id):
            guard let client else { return nil }
            data = try await client.attachmentData(id: id)
        }
        try Task.checkCancellation()
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }
}
