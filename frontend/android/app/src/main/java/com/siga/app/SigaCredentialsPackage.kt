package com.siga.app

import android.content.Context
import android.net.ConnectivityManager
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.uimanager.ViewManager
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class SigaCredentialsPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
    listOf(SigaCredentialsModule(context), SigaNetworkModule(context))

  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}

private class SigaNetworkModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "SigaNetwork"

  @ReactMethod
  fun hasActiveNetwork(promise: Promise) {
    val manager = reactApplicationContext.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    promise.resolve(manager.activeNetwork != null)
  }
}

private class SigaCredentialsModule(context: ReactApplicationContext) :
  ReactContextBaseJavaModule(context) {
  private val preferences = context.getSharedPreferences("siga_credentials", Context.MODE_PRIVATE)
  private val alias = "siga.mobile.password"

  override fun getName() = "SigaCredentials"

  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(alias, null) as? SecretKey)?.let { return it }
    return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
      init(
        KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setKeySize(256)
          .build(),
      )
    }.generateKey()
  }

  @ReactMethod
  fun getPassword(promise: Promise) {
    try {
      val stored = preferences.getString("password", null)
      if (stored == null) {
        promise.resolve(null)
        return
      }
      val (iv, encrypted) = stored.split(':', limit = 2)
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)))
      promise.resolve(cipher.doFinal(Base64.decode(encrypted, Base64.NO_WRAP)).toString(Charsets.UTF_8))
    } catch (_: Exception) {
      promise.reject("SIGA_CREDENTIALS", "Não foi possível ler a credencial protegida. Informe a senha novamente.")
    }
  }

  @ReactMethod
  fun setPassword(password: String, promise: Promise) {
    try {
      val editor = preferences.edit()
      if (password.isEmpty()) {
        editor.remove("password")
      } else {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val iv = Base64.encodeToString(cipher.iv, Base64.NO_WRAP)
        val encrypted = Base64.encodeToString(cipher.doFinal(password.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
        editor.putString("password", "$iv:$encrypted")
      }
      check(editor.commit())
      promise.resolve(null)
    } catch (_: Exception) {
      promise.reject("SIGA_CREDENTIALS", "Não foi possível salvar a credencial protegida.")
    }
  }
}
