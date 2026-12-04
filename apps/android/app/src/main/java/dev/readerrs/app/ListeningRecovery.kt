package dev.readerrs.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Only the non-authorizing reference is stored. The server owns the queue and the checkpoint. */
internal object ListeningRecovery {
    private const val alias = "reader-rs-audio-recovery-v1"
    private fun file(context: Context, origin: String): AtomicFile {
        val hash = MessageDigest.getInstance("SHA-256").digest(origin.toByteArray()).joinToString("") { "%02x".format(it) }
        return AtomicFile(File(context.noBackupFilesDir, "listening-" + hash))
    }

    private fun key(create: Boolean): SecretKey? {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(alias, null) as? SecretKey)?.let { return it }
        if (!create) return null
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }

    fun read(context: Context, origin: String): String? = runCatching {
        val bytes = file(context, origin).openRead().use { it.readBytes() }
        if (bytes.size != 12 + 64 + 16) return null
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(false) ?: return null, GCMParameterSpec(128, bytes, 0, 12))
        cipher.updateAAD(origin.toByteArray())
        String(cipher.doFinal(bytes, 12, bytes.size - 12), Charsets.US_ASCII).takeIf { ListeningGrant.token.matches(it) }
    }.getOrNull()

    fun write(context: Context, origin: String, id: String): Boolean = runCatching {
        require(ListeningGrant.token.matches(id))
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        cipher.updateAAD(origin.toByteArray())
        check(cipher.iv.size == 12)
        val encrypted = cipher.iv + cipher.doFinal(id.toByteArray(Charsets.US_ASCII))
        val file = file(context, origin)
        val out = file.startWrite()
        try { out.write(encrypted); file.finishWrite(out) }
        catch (error: Exception) { file.failWrite(out); throw error }
    }.isSuccess

    fun clear(context: Context, origin: String) = file(context, origin).delete()
}
