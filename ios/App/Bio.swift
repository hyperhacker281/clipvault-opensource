import Foundation
import LocalAuthentication
import Security

// Face ID vault unlock: the raw vault key lives in the Keychain behind Face ID (this device only,
// removed by iPadOS if Face ID is reset). Same contract as the Android app's Bio.kt.
enum Bio {
    private static let service = "org.selfhosted.clipvault.vault"
    private static let account = "vault-key"

    static func status() -> String {
        var err: NSError?
        return LAContext().canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &err) ? "ready" : "none"
    }

    static func enabled() -> Bool {
        let ctx = LAContext()
        ctx.interactionNotAllowed = true
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account, kSecUseAuthenticationContext as String: ctx]
        let s = SecItemCopyMatching(q as CFDictionary, nil)
        return s == errSecSuccess || s == errSecInteractionNotAllowed
    }

    static func disable() {
        SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                       kSecAttrAccount as String: account] as CFDictionary)
    }

    static func enroll(rawKeyB64: String) throws {
        guard let data = Data(base64Encoded: rawKeyB64) else { throw BioError("bad key") }
        disable()
        var cfErr: Unmanaged<CFError>?
        guard let access = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .biometryCurrentSet, &cfErr) else {
            throw BioError("Face ID is not set up")
        }
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                kSecAttrAccount as String: account, kSecAttrAccessControl as String: access,
                                kSecValueData as String: data]
        let s = SecItemAdd(q as CFDictionary, nil)
        guard s == errSecSuccess else { throw BioError("Keychain error \(s)") }
    }

    /// Asks for Face ID and returns the raw vault key (base64). Errors: "cancelled", "invalidated".
    static func unlock() async throws -> String {
        let ctx = LAContext()
        ctx.localizedReason = "Unlock your vault"
        return try await withCheckedThrowingContinuation { cont in
            DispatchQueue.global(qos: .userInitiated).async {
                var out: CFTypeRef?
                let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
                                        kSecAttrAccount as String: account, kSecReturnData as String: true,
                                        kSecUseAuthenticationContext as String: ctx]
                let s = SecItemCopyMatching(q as CFDictionary, &out)
                switch s {
                case errSecSuccess:
                    cont.resume(returning: (out as! Data).base64EncodedString())
                case errSecUserCanceled, errSecAuthFailed:
                    cont.resume(throwing: BioError("cancelled"))
                case errSecItemNotFound:
                    cont.resume(throwing: BioError("invalidated"))
                default:
                    cont.resume(throwing: BioError("Keychain error \(s)"))
                }
            }
        }
    }
}

struct BioError: LocalizedError {
    let message: String
    init(_ m: String) { message = m }
    var errorDescription: String? { message }
}
