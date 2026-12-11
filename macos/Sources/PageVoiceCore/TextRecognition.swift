import Foundation
import Vision

// On-device OCR. Slow, so call it off the main thread.
public func recognizeText(_ image: VNImageRequestHandler) throws -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = true
    request.automaticallyDetectsLanguage = true
    try image.perform([request])
    let lines = (request.results ?? []).compactMap { observation -> OCRLine? in
        guard let text = observation.topCandidates(1).first?.string else { return nil }
        let box = observation.boundingBox
        return OCRLine(text: text, minX: box.minX, minY: 1 - box.maxY, maxX: box.maxX, maxY: 1 - box.minY)
    }
    return joinOCRLines(lines)
}
