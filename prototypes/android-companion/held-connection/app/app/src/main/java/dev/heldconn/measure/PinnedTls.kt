package dev.heldconn.measure

import android.content.Context
import android.content.pm.PackageManager
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import java.net.Socket
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.Principal
import java.security.PrivateKey
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.security.spec.ECGenParameterSpec
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.SSLSocketFactory
import javax.net.ssl.X509ExtendedKeyManager
import javax.net.ssl.X509TrustManager
import javax.security.auth.x500.X500Principal

/**
 * TLS with a pinned key on each side: the phone's P-256 key never leaves the
 * Android Keystore, and the server is trusted by its public key alone.
 */
object PinnedTls {
    private const val STORE = "AndroidKeyStore"
    private val alias =
        if (BuildConfig.KEY_ALLOWS_DIGEST_NONE) "heldconn-connection-key" else "heldconn-connection-key-sha256-only"

    class Material(val socketFactory: SSLSocketFactory, val trustManager: X509TrustManager, val keyFacts: Map<String, Any?>)

    fun build(context: Context): Material {
        val store = KeyStore.getInstance(STORE).apply { load(null) }
        val made = !store.containsAlias(alias)
        if (made) generateKey()
        val key = store.getKey(alias, null) as PrivateKey
        val info = KeyFactory.getInstance(key.algorithm, STORE).getKeySpec(key, KeyInfo::class.java)

        val trust = PinTrustManager(BuildConfig.SERVER_PIN)
        val sslContext = SSLContext.getInstance("TLS")
        sslContext.init(arrayOf(KeystoreKeyManager(store, alias)), arrayOf(trust), null)

        val facts = mapOf(
            "keyMade" to made,
            "keySecurityLevel" to securityLevelName(info.securityLevel),
            "keyDigestNone" to BuildConfig.KEY_ALLOWS_DIGEST_NONE,
            "strongBoxOnDevice" to context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE),
        )
        return Material(sslContext.socketFactory, trust, facts)
    }

    private fun generateKey() {
        val digests =
            if (BuildConfig.KEY_ALLOWS_DIGEST_NONE) arrayOf(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_NONE)
            else arrayOf(KeyProperties.DIGEST_SHA256)
        val spec = KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(*digests)
            .setCertificateSubject(X500Principal("CN=heldconn-phone"))
            .build()
        KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, STORE).apply { initialize(spec) }.generateKeyPair()
    }

    private fun securityLevelName(level: Int): String = when (level) {
        KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongbox"
        KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> "trusted-environment"
        KeyProperties.SECURITY_LEVEL_SOFTWARE -> "software"
        KeyProperties.SECURITY_LEVEL_UNKNOWN_SECURE -> "unknown-secure"
        else -> "unknown"
    }

    fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}

/** Offers the one Keystore key as the TLS client key. The private key stays opaque. */
private class KeystoreKeyManager(private val store: KeyStore, private val alias: String) : X509ExtendedKeyManager() {
    override fun chooseClientAlias(keyType: Array<out String>?, issuers: Array<out Principal>?, socket: Socket?) = alias
    override fun chooseEngineClientAlias(keyType: Array<out String>?, issuers: Array<out Principal>?, engine: SSLEngine?) = alias
    override fun getClientAliases(keyType: String?, issuers: Array<out Principal>?) = arrayOf(alias)
    override fun getCertificateChain(alias: String?): Array<X509Certificate> =
        store.getCertificateChain(this.alias).map { it as X509Certificate }.toTypedArray()

    override fun getPrivateKey(alias: String?): PrivateKey = store.getKey(this.alias, null) as PrivateKey
    override fun getServerAliases(keyType: String?, issuers: Array<out Principal>?): Array<String>? = null
    override fun chooseServerAlias(keyType: String?, issuers: Array<out Principal>?, socket: Socket?): String? = null
}

/** Trusts exactly one server public key and nothing else: no CA, no hostname. */
private class PinTrustManager(private val pinHex: String) : X509TrustManager {
    override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        val leaf = chain?.firstOrNull() ?: throw CertificateException("the server sent no certificate")
        val got = PinnedTls.sha256Hex(leaf.publicKey.encoded)
        if (!MessageDigest.isEqual(got.toByteArray(), pinHex.toByteArray())) {
            throw CertificateException("the server's key does not match the pinned key")
        }
    }

    override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) {
        throw CertificateException("this app never accepts a client")
    }

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}
