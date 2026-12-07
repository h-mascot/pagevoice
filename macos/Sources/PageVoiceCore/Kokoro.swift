import Foundation

public enum KokoroError: Error, LocalizedError {
    case http(Int)

    public var errorDescription: String? {
        switch self {
        case .http(let status): return "Kokoro returned HTTP \(status)"
        }
    }
}

public enum KokoroAPI {
    public static let baseURL = URL(string: "http://127.0.0.1:8881")!
    public static let defaultVoice = "af_heart"

    public static func parseVoices(_ data: Data) -> [String]? {
        guard let json = try? JSONSerialization.jsonObject(with: data) else { return nil }
        let list: [Any]
        if let array = json as? [Any] { list = array }
        else if let object = json as? [String: Any], let array = object["voices"] as? [Any] { list = array }
        else { return nil }
        return list.compactMap { item in
            if let id = item as? String { return id }
            if let object = item as? [String: Any] { return (object["id"] ?? object["name"]) as? String }
            return nil
        }
    }

    public static func speechRequest(voice: String, text: String, speed: Double) -> URLRequest {
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/text-to-speech").appendingPathComponent(voice))
        request.httpMethod = "POST"
        request.timeoutInterval = 30
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let body: [String: Any] = ["text": text, "speed": min(3.0, max(0.5, speed))]
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        return request
    }

    // Any HTTP answer from /v1/voices means the server is alive; only connection errors mean it is not.
    public static func probeVoices() async -> [String]? {
        var request = URLRequest(url: baseURL.appendingPathComponent("v1/voices"))
        request.timeoutInterval = 2
        guard let (data, _) = try? await URLSession.shared.data(for: request) else { return nil }
        return parseVoices(data) ?? []
    }

    public static func synthesize(voice: String, text: String, speed: Double) async throws -> Data {
        let (data, response) = try await URLSession.shared.data(for: speechRequest(voice: voice, text: text, speed: speed))
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw KokoroError.http(status) }
        return data
    }
}
