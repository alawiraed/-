package com.example.auth

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.util.Log
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.NoCredentialException
import com.example.R
import com.example.data.OnlineRoomRepository
import com.example.data.UserProfileRepository
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential.Companion.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseAuthRecentLoginRequiredException
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.auth.auth
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext

/**
 * Single isolated authentication boundary for the Android app.
 *
 * Host operations use [signInWithGoogle] / [isHostAccount].
 * Presenter join operations route exclusively through [ensurePresenterPlayerSession]
 * so switching the joining-player auth provider later requires changing only that method.
 */
object AuthGateway {

  private tailrec fun Context.findActivity(): Activity? =
    when (this) {
      is Activity -> this
      is ContextWrapper -> baseContext.findActivity()
      else -> null
    }

  fun currentUser(): FirebaseUser? = Firebase.auth.currentUser

  fun isSignedIn(): Boolean = Firebase.auth.currentUser != null

  fun isHostAccount(user: FirebaseUser? = Firebase.auth.currentUser): Boolean {
    return user != null && !user.isAnonymous
  }

  fun attemptAutoSignIn(
    context: Context,
    credentialManager: CredentialManager,
    onAuthSuccess: () -> Unit,
    onUnauthenticated: () -> Unit,
    scope: CoroutineScope,
  ) {
    if (Firebase.auth.currentUser != null) {
      onAuthSuccess()
      return
    }
    val clientId =
      try {
        context.getString(R.string.default_web_client_id)
      } catch (_: Exception) {
        onUnauthenticated()
        return
      }
    val googleIdOption =
      GetGoogleIdOption.Builder()
        .setFilterByAuthorizedAccounts(true)
        .setServerClientId(clientId)
        .setAutoSelectEnabled(true)
        .build()
    val request = GetCredentialRequest.Builder().addCredentialOption(googleIdOption).build()
    scope.launch {
      try {
        val cred = credentialManager.getCredential(context, request).credential
        if (cred is CustomCredential && cred.type == TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
          val token = GoogleIdTokenCredential.createFrom(cred.data).idToken
          Firebase.auth.signInWithCredential(GoogleAuthProvider.getCredential(token, null)).await()
          onAuthSuccess()
        } else {
          onUnauthenticated()
        }
      } catch (_: Exception) {
        onUnauthenticated()
      }
    }
  }

  private fun formatCredentialError(e: Throwable): String {
    val raw = buildString {
      append(e.message ?: "")
      if (e is GetCredentialException && !e.errorMessage.isNullOrBlank()) {
        append(" ")
        append(e.errorMessage)
      }
    }.trim()
    val lower = raw.lowercase()
    return when {
      "16" in lower || "10" in lower || "28444" in lower || "developer" in lower ||
        "authorized" in lower || "sha" in lower || "signature" in lower ||
        e is GetCredentialProviderConfigurationException -> {
        "تعذّر التحقق من بصمة التطبيق (SHA-1) مع Firebase. تأكد من مطابقة debug.keystore أو تسجيل بصمة SHA-1 في Firebase Console."
      }
      e is NoCredentialException || "matching credential" in lower -> {
        "لم يتم العثور على حساب Google متاح أو أن إعدادات OAuth في Firebase غير مطابقة لبصمة التطبيق (SHA-1)."
      }
      "network" in lower -> {
        "تعذّر الاتصال بالإنترنت أثناء تسجيل الدخول بحساب Google."
      }
      raw.isNotBlank() -> "تعذّر تسجيل الدخول بحساب Google: $raw"
      else -> "تعذّر تسجيل الدخول بحساب Google، حاول مجدداً."
    }
  }

  fun signInWithGoogle(
    context: Context,
    credentialManager: CredentialManager,
    onAuthSuccess: () -> Unit,
    onAuthError: (String) -> Unit,
    scope: CoroutineScope,
    onAuthCancelled: () -> Unit = {},
  ) {
    val activity = context.findActivity()
    if (activity == null) {
      onAuthError("Activity context required for Google Sign-In")
      return
    }
    val clientId =
      try {
        activity.getString(R.string.default_web_client_id)
      } catch (_: Exception) {
        onAuthError("إعدادات تسجيل الدخول ناقصة: default_web_client_id غير موجود")
        return
      }
    val signInOption = GetSignInWithGoogleOption.Builder(serverClientId = clientId).build()
    val request = GetCredentialRequest.Builder().addCredentialOption(signInOption).build()
    scope.launch {
      try {
        val cred = credentialManager.getCredential(activity, request).credential
        if (cred is CustomCredential && cred.type == TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
          val token = GoogleIdTokenCredential.createFrom(cred.data).idToken
          Firebase.auth.signInWithCredential(GoogleAuthProvider.getCredential(token, null)).await()
          onAuthSuccess()
        } else {
          onAuthError("نوع بيانات الاعتماد غير متوافق: ${cred.type}")
        }
      } catch (e: GetCredentialCancellationException) {
        val detail = (e.errorMessage?.toString() ?: e.message.orEmpty()).trim()
        val lower = detail.lowercase()
        val isGenuineUserCancel =
          detail.isBlank() ||
            ("activity is cancelled by the user" in lower &&
              "16" !in lower && "developer" !in lower && "authorized" !in lower && "credential" !in lower)
        Log.w("Auth", "Google Sign-In cancelled ($detail)", e)
        if (isGenuineUserCancel) {
          onAuthCancelled()
        } else {
          onAuthError(formatCredentialError(e))
        }
      } catch (e: GetCredentialException) {
        Log.e("Auth", "Google Sign-In credential failure: ${e.type} - ${e.errorMessage}", e)
        onAuthError(formatCredentialError(e))
      } catch (e: Exception) {
        Log.e("Auth", "Google Sign-In failed", e)
        onAuthError(formatCredentialError(e))
      }
    }
  }

  /**
   * Single swap point for joining a Presenter Buzzer room as a player.
   * Ensures an authenticated Firebase session exists before reading/joining the room.
   */
  suspend fun ensurePresenterPlayerSession(
    context: Context,
    credentialManager: CredentialManager,
  ): Result<FirebaseUser> {
    val existing = Firebase.auth.currentUser
    if (existing != null) {
      return Result.success(existing)
    }
    val activity = context.findActivity()
      ?: return Result.failure(IllegalStateException("يتطلب تسجيل الدخول نافذة نشطة"))
    val clientId =
      try {
        activity.getString(R.string.default_web_client_id)
      } catch (_: Exception) {
        return Result.failure(IllegalStateException("إعدادات تسجيل الدخول ناقصة: default_web_client_id غير موجود"))
      }
    val signInOption = GetSignInWithGoogleOption.Builder(serverClientId = clientId).build()
    val request = GetCredentialRequest.Builder().addCredentialOption(signInOption).build()
    return try {
      val cred = credentialManager.getCredential(activity, request).credential
      if (cred is CustomCredential && cred.type == TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
        val token = GoogleIdTokenCredential.createFrom(cred.data).idToken
        val authRes = Firebase.auth.signInWithCredential(GoogleAuthProvider.getCredential(token, null)).await()
        val user = authRes.user ?: Firebase.auth.currentUser
        if (user != null) Result.success(user)
        else Result.failure(IllegalStateException("تعذّر إتمام تسجيل الدخول"))
      } else {
        Result.failure(IllegalStateException("نوع بيانات الاعتماد غير متوافق: ${cred.type}"))
      }
    } catch (e: GetCredentialCancellationException) {
      Result.failure(IllegalStateException("تم إلغاء تسجيل الدخول قبل الانضمام إلى الغرفة"))
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      Result.failure(IllegalStateException(formatCredentialError(e)))
    }
  }

  /**
   * Host room creation requires a full Google account session.
   */
  suspend fun ensureHostSession(
    context: Context,
    credentialManager: CredentialManager,
  ): Result<FirebaseUser> {
    val existing = Firebase.auth.currentUser
    if (existing != null && !existing.isAnonymous) {
      return Result.success(existing)
    }
    return ensurePresenterPlayerSession(context, credentialManager).mapCatching { user ->
      check(!user.isAnonymous) { "يتطلب إنشاء غرفة المقدّم تسجيل الدخول بحساب Google" }
      user
    }
  }

  fun signOut(
    credentialManager: CredentialManager,
    scope: CoroutineScope,
    onSignOutComplete: () -> Unit = {},
  ) {
    scope.launch {
      withContext(NonCancellable) {
        try {
          credentialManager.clearCredentialState(ClearCredentialStateRequest())
        } catch (e: Exception) {
          Log.w("Auth", "Failed to clear credential state: ${e.message}")
        } finally {
          Firebase.auth.signOut()
          onSignOutComplete()
        }
      }
    }
  }

  private suspend fun reauthenticateWithGoogle(
    activity: Activity,
    credentialManager: CredentialManager,
    user: FirebaseUser,
  ) {
    val clientId = activity.getString(R.string.default_web_client_id)
    val signInOption = GetSignInWithGoogleOption.Builder(serverClientId = clientId).build()
    val request = GetCredentialRequest.Builder().addCredentialOption(signInOption).build()
    val cred = credentialManager.getCredential(activity, request).credential
    if (cred is CustomCredential && cred.type == TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
      val token = GoogleIdTokenCredential.createFrom(cred.data).idToken
      user.reauthenticate(GoogleAuthProvider.getCredential(token, null)).await()
    } else {
      throw IllegalStateException("تعذّر التحقق من هوية الحساب")
    }
  }

  suspend fun deleteSignedInAccount(
    context: Context,
    credentialManager: CredentialManager,
    activeRoomCode: String?,
    userProfileRepository: UserProfileRepository,
    onlineRoomRepository: OnlineRoomRepository,
  ): Result<Unit> {
    val user =
      Firebase.auth.currentUser
        ?: return Result.failure(IllegalStateException("لا يوجد حساب مسجّل حالياً"))
    val uid = user.uid
    return try {
      val lastSignIn = user.metadata?.lastSignInTimestamp ?: 0L
      val needsRecentCheck = lastSignIn == 0L || (System.currentTimeMillis() - lastSignIn) > 4 * 60 * 1000L
      if (needsRecentCheck) {
        val activity =
          context.findActivity()
            ?: return Result.failure(IllegalStateException("يتطلب تأكيد الحساب نافذة نشطة"))
        reauthenticateWithGoogle(activity, credentialManager, user)
      }

      if (!activeRoomCode.isNullOrBlank()) {
        onlineRoomRepository.closeOrDeleteRoom(activeRoomCode)
      }
      userProfileRepository.deleteAllUserData(uid).getOrThrow()

      try {
        user.delete().await()
      } catch (recentEx: FirebaseAuthRecentLoginRequiredException) {
        val activity = context.findActivity() ?: throw recentEx
        reauthenticateWithGoogle(activity, credentialManager, user)
        user.delete().await()
      }

      withContext(NonCancellable) {
        runCatching { credentialManager.clearCredentialState(ClearCredentialStateRequest()) }
        Firebase.auth.signOut()
      }
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: GetCredentialCancellationException) {
      Log.w("Auth", "Re-authentication cancelled before account deletion: ${e.message}", e)
      Result.failure(IllegalStateException("تم إلغاء تأكيد الحساب. يرجى إعادة المحاولة لحذف الحساب نهائياً"))
    } catch (e: Exception) {
      Log.e("Auth", "Failed to delete account", e)
      Result.failure(e)
    }
  }
}
