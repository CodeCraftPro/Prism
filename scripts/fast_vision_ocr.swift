import Foundation
import Vision
import ImageIO
import CoreGraphics

struct VisionResult: Encodable {
    let path: String
    let ocr: [String]
    let labels: [String]
    let textArea: Double
    let textRegions: Int
    let boxCount: Int
    let boxArea: Double
    let faceCount: Int
    let faceArea: Double
    let width: Int
    let height: Int
    let hasAlpha: Bool
    let error: String?
}

func loadImageInfo(at path: String, maxPixelSize: Int = 768) -> (CGImage?, Int, Int, Bool) {
    guard let attrs = try? FileManager.default.attributesOfItem(atPath: path),
          let fileSize = attrs[.size] as? NSNumber,
          fileSize.intValue > 0 else {
        return (nil, 0, 0, false)
    }
    let url = URL(fileURLWithPath: path)
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else {
        return (nil, 0, 0, false)
    }

    var origW = 0
    var origH = 0
    var hasAlpha = false
    if let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] {
        origW = (props[kCGImagePropertyPixelWidth] as? Int) ?? 0
        origH = (props[kCGImagePropertyPixelHeight] as? Int) ?? 0
        hasAlpha = (props[kCGImagePropertyHasAlpha] as? Bool) ?? false
    }
    guard origW > 0 && origH > 0 else {
        return (nil, origW, origH, hasAlpha)
    }

    let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceShouldCacheImmediately: true,
        kCGImageSourceThumbnailMaxPixelSize: maxPixelSize
    ]
    let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    return (cg, origW, origH, hasAlpha)
}

func analyzeImage(path: String) -> VisionResult {
    let (maybeCG, origW, origH, hasAlpha) = loadImageInfo(at: path, maxPixelSize: 896)
    guard let cgImage = maybeCG else {
        return VisionResult(
            path: path, ocr: [], labels: [], textArea: 0.0, textRegions: 0,
            boxCount: 0, boxArea: 0.0, faceCount: 0, faceArea: 0.0, width: origW, height: origH, hasAlpha: hasAlpha,
            error: "Failed to decode image"
        )
    }

    let boxRequest = VNDetectTextRectanglesRequest()
    boxRequest.reportCharacterBoxes = false
    boxRequest.usesCPUOnly = true

    let textRequest = VNRecognizeTextRequest()
    textRequest.recognitionLevel = .fast
    textRequest.usesLanguageCorrection = false
    textRequest.minimumTextHeight = 0.015
    textRequest.usesCPUOnly = true

    let classifyRequest = VNClassifyImageRequest()
    classifyRequest.usesCPUOnly = true
    let faceRequest = VNDetectFaceRectanglesRequest()
    faceRequest.usesCPUOnly = true

    let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
    do {
        try handler.perform([boxRequest, textRequest, classifyRequest, faceRequest])
    } catch {
        return VisionResult(
            path: path, ocr: [], labels: [], textArea: 0.0, textRegions: 0,
            boxCount: 0, boxArea: 0.0, faceCount: 0, faceArea: 0.0, width: origW, height: origH, hasAlpha: hasAlpha,
            error: error.localizedDescription
        )
    }

    let protectLowConfPeople: Set<String> = [
        "people", "adult", "child", "baby", "infant", "toddler", "teen", "person", "portrait", "face", "crowd", "crib", "cradle"
    ]
    var labels: [String] = (classifyRequest.results ?? [])
        .filter { $0.confidence >= 0.25 }
        .prefix(8)
        .map { $0.identifier }
    for obs in (classifyRequest.results ?? []) where obs.confidence >= 0.08 && obs.confidence < 0.25 {
        if protectLowConfPeople.contains(obs.identifier.lowercased()) && !labels.contains(obs.identifier) {
            labels.append(obs.identifier)
        }
    }
    let boxes = boxRequest.results ?? []
    let boxCount = boxes.count
    let boxArea = min(1.0, boxes.reduce(0.0) { acc, b in
        acc + Double(b.boundingBox.width * b.boundingBox.height)
    })

    let textResults = textRequest.results ?? []

    var ocrLines: [String] = []
    var totalArea: Double = 0.0
    var regionCount = 0

    for obs in textResults {
        if let text = obs.topCandidates(1).first?.string.trimmingCharacters(in: .whitespacesAndNewlines),
           !text.isEmpty {
            ocrLines.append(text)
            let box = obs.boundingBox
            totalArea += Double(box.width * box.height)
            regionCount += 1
        }
    }

    let validFaces = (faceRequest.results ?? []).filter { $0.confidence >= 0.45 }
    let faceCount = validFaces.count
    let faceArea = min(1.0, validFaces.reduce(0.0) { acc, f in
        acc + Double(f.boundingBox.width * f.boundingBox.height)
    })

    return VisionResult(
        path: path,
        ocr: ocrLines,
        labels: labels,
        textArea: min(1.0, totalArea),
        textRegions: regionCount,
        boxCount: boxCount,
        boxArea: boxArea,
        faceCount: faceCount,
        faceArea: faceArea,
        width: origW,
        height: origH,
        hasAlpha: hasAlpha,
        error: nil
    )
}

var paths: [String] = []
while let line = readLine() {
    let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmed.isEmpty {
        paths.append(trimmed)
    }
}

let outputLock = NSLock()
let encoder = JSONEncoder()
// All requests run CPU-only to prevent ANE/XPC deadlocks, allowing safe 4-way CPU parallelism
let concurrency = 4
let semaphore = DispatchSemaphore(value: concurrency)
let group = DispatchGroup()

for path in paths {
    semaphore.wait()
    group.enter()
    DispatchQueue.global(qos: .userInitiated).async {
        defer {
            semaphore.signal()
            group.leave()
        }
        autoreleasepool {
            let result = analyzeImage(path: path)
            if let data = try? encoder.encode(result),
               let jsonStr = String(data: data, encoding: .utf8) {
                outputLock.lock()
                print(jsonStr)
                fflush(stdout)
                outputLock.unlock()
            }
        }
    }
}

group.wait()
