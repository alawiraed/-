package com.example.data

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.util.Log
import androidx.annotation.Keep
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.CustomCredential
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.GetCredentialProviderConfigurationException
import androidx.credentials.exceptions.NoCredentialException
import com.example.R
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential.Companion.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL
import com.google.firebase.Firebase
import com.google.firebase.Timestamp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseAuthRecentLoginRequiredException
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.auth.auth
import com.google.firebase.firestore.DocumentId
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import com.google.firebase.firestore.IgnoreExtraProperties
import com.google.firebase.firestore.Query
import com.google.firebase.firestore.ServerTimestamp
import com.google.firebase.firestore.snapshots
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch
import kotlinx.coroutines.tasks.await
import kotlinx.coroutines.withContext
import java.security.SecureRandom
import org.json.JSONArray
import org.json.JSONObject

enum class OperationType(val value: String) {
  CREATE("create"),
  UPDATE("update"),
  DELETE("delete"),
  LIST("list"),
  GET("get"),
  WRITE("write"),
}

fun handleFirestoreError(
  exception: Throwable,
  operationType: OperationType,
  path: String?,
): String {
  val causes = generateSequence(exception) { it.cause }
  val rootError =
    causes.firstOrNull { it is FirebaseFirestoreException }
      ?: causes.firstOrNull { it !is CancellationException }
      ?: exception

  val currentUser = Firebase.auth.currentUser
  val providerInfoList =
    currentUser?.providerData?.map { provider ->
      JSONObject().apply {
        put("providerId", provider.providerId)
        put("email", provider.email)
      }
    } ?: emptyList()

  val authInfoJson =
    JSONObject().apply {
      put("userId", currentUser?.uid)
      put("email", currentUser?.email)
      put("emailVerified", currentUser?.isEmailVerified)
      put("tenantId", currentUser?.tenantId)
      put("providerInfo", JSONArray(providerInfoList))
    }

  val errorInfoJson =
    JSONObject().apply {
      put("error", rootError.message ?: rootError.toString())
      put("operationType", operationType.value)
      put("path", path)
      put("authInfo", authInfoJson)
    }

  val jsonString = errorInfoJson.toString()
  Log.e("FirestoreError", "Firestore Error: $jsonString")
  return jsonString
}

@Keep
@IgnoreExtraProperties
data class UserProfile(
  @DocumentId val id: String = "",
  val userId: String = "",
  val displayName: String = "",
  val email: String? = null,
  val photoUrl: String? = null,
  val matchesPlayed: Long = 0L,
  @ServerTimestamp val createdAt: Timestamp? = null,
  @ServerTimestamp val updatedAt: Timestamp? = null,
)

@Keep
@IgnoreExtraProperties
data class MatchRecord(
  @DocumentId val id: String = "",
  val userId: String = "",
  val winnerTeam: String = "red",
  val winnerName: String = "",
  val redName: String = "",
  val blueName: String = "",
  val boardSize: Int = 5,
  val durationSeconds: Long = 0L,
  val redCorrect: Int = 0,
  val blueCorrect: Int = 0,
  @ServerTimestamp val createdAt: Timestamp? = null,
)

class UserProfileRepository(
  private val db: FirebaseFirestore,
  private val auth: FirebaseAuth = Firebase.auth,
) {
  constructor(
    context: Context
  ) : this(
    FirebaseFirestore.getInstance(
      context.applicationContext.getString(R.string.firestore_database_id)
    )
  )

  private fun requireUserId(): String {
    return auth.currentUser?.uid
      ?: throw IllegalStateException("User must be signed in with Google before accessing Firestore.")
  }

  fun observeProfile(userId: String): Flow<UserProfile?> = flow {
    val uid = requireUserId()
    check(uid == userId) { "Signed-in user mismatch" }
    val docRef = db.collection("users").document(uid)
    val path = docRef.path
    emitAll(
      docRef
        .snapshots()
        .map { snapshot ->
          if (!snapshot.exists()) null
          else snapshot.toObject(UserProfile::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
        }
        .catch { error ->
          val firestoreError =
            generateSequence(error) { it.cause }
              .filterIsInstance<FirebaseFirestoreException>()
              .firstOrNull()
          if (firestoreError == null && error is CancellationException) throw error
          val exceptionToLog = firestoreError ?: (error as? Exception)
          if (exceptionToLog != null && auth.currentUser?.uid == uid) {
            handleFirestoreError(exceptionToLog, OperationType.GET, path)
          }
          throw error
        }
    )
  }

  suspend fun upsertSignedInProfile(user: FirebaseUser): Result<Unit> {
    val docRef = db.collection("users").document(user.uid)
    val docPath = docRef.path
    return try {
      val uid = requireUserId()
      check(uid == user.uid) { "Signed-in user mismatch" }
      val safeName =
        (user.displayName?.takeIf { it.isNotBlank() }
          ?: user.email?.substringBefore("@")?.takeIf { it.isNotBlank() }
          ?: "لاعب")
          .take(80)
      val safeEmail = user.email?.takeIf { it.isNotBlank() }?.take(160)
      val safePhoto = user.photoUrl?.toString()?.takeIf { it.isNotBlank() }?.take(500)

      val snapshot = docRef.get().await()
      if (!snapshot.exists()) {
        val createPayload =
          buildMap<String, Any> {
            put("userId", uid)
            put("displayName", safeName)
            if (safeEmail != null) put("email", safeEmail)
            if (safePhoto != null) put("photoUrl", safePhoto)
            put("matchesPlayed", 0L)
            put("createdAt", FieldValue.serverTimestamp())
            put("updatedAt", FieldValue.serverTimestamp())
          }
        docRef.set(createPayload).await()
      } else {
        val updatePayload =
          buildMap<String, Any> {
            put("displayName", safeName)
            if (safeEmail != null) put("email", safeEmail)
            if (safePhoto != null) put("photoUrl", safePhoto)
            put("updatedAt", FieldValue.serverTimestamp())
          }
        docRef.update(updatePayload).await()
      }
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.WRITE, docPath)
      Result.failure(e)
    }
  }

  suspend fun incrementMatchesPlayed(userId: String): Result<Unit> {
    val docRef = db.collection("users").document(userId)
    val docPath = docRef.path
    return try {
      val uid = requireUserId()
      check(uid == userId) { "Signed-in user mismatch" }
      docRef
        .update(
          mapOf(
            "matchesPlayed" to FieldValue.increment(1L),
            "updatedAt" to FieldValue.serverTimestamp(),
          )
        )
        .await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.UPDATE, docPath)
      Result.failure(e)
    }
  }

  fun observeMatchHistory(userId: String): Flow<List<MatchRecord>> = flow {
    val uid = requireUserId()
    check(uid == userId) { "Signed-in user mismatch" }
    val colRef = db.collection("users").document(uid).collection("matches")
    val path = colRef.path
    emitAll(
      colRef
        .orderBy("createdAt", Query.Direction.DESCENDING)
        .limit(50)
        .snapshots()
        .map { snapshot ->
          snapshot.documents.mapNotNull { doc ->
            doc.toObject(MatchRecord::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
          }
        }
        .catch { error ->
          val firestoreError =
            generateSequence(error) { it.cause }
              .filterIsInstance<FirebaseFirestoreException>()
              .firstOrNull()
          if (firestoreError == null && error is CancellationException) throw error
          val exceptionToLog = firestoreError ?: (error as? Exception)
          if (exceptionToLog != null && auth.currentUser?.uid == uid) {
            handleFirestoreError(exceptionToLog, OperationType.LIST, path)
          }
          throw error
        }
    )
  }

  suspend fun addMatchRecord(
    userId: String,
    winnerTeam: String,
    winnerName: String,
    redName: String,
    blueName: String,
    boardSize: Int,
    durationSeconds: Long,
    redCorrect: Int,
    blueCorrect: Int,
  ): Result<Unit> {
    val colRef = db.collection("users").document(userId).collection("matches")
    val docRef = colRef.document()
    val docPath = docRef.path
    return try {
      val uid = requireUserId()
      check(uid == userId) { "Signed-in user mismatch" }
      val safeTeam = if (winnerTeam == "blue") "blue" else "red"
      val safeRed = redName.trim().ifEmpty { "الفريق الأول" }.take(60)
      val safeBlue = blueName.trim().ifEmpty { "الفريق الثاني" }.take(60)
      val safeWinner = winnerName.trim().ifEmpty { if (safeTeam == "red") safeRed else safeBlue }.take(60)
      val safeBoardSize = boardSize.coerceIn(3, 7)
      val safeDuration = durationSeconds.coerceIn(0L, 86400L)
      val safeRedCorrect = redCorrect.coerceIn(0, 200)
      val safeBlueCorrect = blueCorrect.coerceIn(0, 200)

      val payload =
        mapOf(
          "userId" to uid,
          "winnerTeam" to safeTeam,
          "winnerName" to safeWinner,
          "redName" to safeRed,
          "blueName" to safeBlue,
          "boardSize" to safeBoardSize,
          "durationSeconds" to safeDuration,
          "redCorrect" to safeRedCorrect,
          "blueCorrect" to safeBlueCorrect,
          "createdAt" to FieldValue.serverTimestamp(),
        )
      docRef.set(payload).await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.CREATE, docPath)
      Result.failure(e)
    }
  }

  suspend fun deleteMatchRecord(userId: String, matchId: String): Result<Unit> {
    val safeId = matchId.trim()
    val docRef = db.collection("users").document(userId).collection("matches").document(safeId)
    val docPath = docRef.path
    return try {
      val uid = requireUserId()
      check(uid == userId) { "Signed-in user mismatch" }
      require(safeId.isNotEmpty() && safeId.length <= 128) { "Invalid matchId" }
      docRef.delete().await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.DELETE, docPath)
      Result.failure(e)
    }
  }

  suspend fun deleteAllUserData(userId: String): Result<Unit> {
    val matchesRef = db.collection("users").document(userId).collection("matches")
    val userDocRef = db.collection("users").document(userId)
    return try {
      val uid = requireUserId()
      check(uid == userId) { "Signed-in user mismatch" }
      while (true) {
        val snap = matchesRef.limit(450).get().await()
        if (snap.isEmpty) break
        val batch = db.batch()
        snap.documents.forEach { batch.delete(it.reference) }
        batch.commit().await()
      }
      userDocRef.delete().await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.DELETE, userDocRef.path)
      Result.failure(e)
    }
  }
}

@Keep
@IgnoreExtraProperties
data class OnlineRoom(
  @DocumentId val id: String = "",
  val roomCode: String = "",
  val hostUid: String = "",
  val hostName: String = "",
  val guestUid: String? = null,
  val guestName: String? = null,
  val memberUids: List<String> = emptyList(),
  val status: String = "waiting",
  val hostReady: Boolean = false,
  val guestReady: Boolean = false,
  val redName: String = "الفريق الأول",
  val blueName: String = "الفريق الثاني",
  val redColor: String = "purple",
  val blueColor: String = "lilac",
  val redTone: String = "classic_low",
  val blueTone: String = "crystal_bell",
  val boardSize: Int = 5,
  val difficultyMode: String = "progressive",
  val totalRounds: Int = 1,
  val currentRound: Int = 1,
  val redRoundWins: Int = 0,
  val blueRoundWins: Int = 0,
  val gamePhase: String = "pick_cell",
  val turn: String = "red",
  val boardLetters: List<String> = emptyList(),
  val boardOwners: List<String> = emptyList(),
  val selectedR: Int = -1,
  val selectedC: Int = -1,
  val questionId: String = "",
  val questionLetter: String = "",
  val questionType: String = "",
  val questionText: String = "",
  val questionAnswer: String = "",
  val buzzWinner: String = "",
  val buzzOpenedAtMs: Long = 0L,
  val lockedRed: Boolean = false,
  val lockedBlue: Boolean = false,
  val redSkips: Int = 2,
  val blueSkips: Int = 2,
  val redCorrect: Int = 0,
  val blueCorrect: Int = 0,
  val answerRevealed: Boolean = false,
  val winnerTeam: String = "",
  val winningPath: List<String> = emptyList(),
  val matchStartedAtMs: Long = 0L,
  val questionStartedAtMs: Long = 0L,
  val skipRequestStatus: String = "",
  val skipRequestBy: String = "",
  val quickMsgId: String = "",
  val quickMsgKey: String = "",
  val quickMsgSender: String = "",
  val quickMsgText: String = "",
  val submittedAnswer: String = "",
  val revengeRequestStatus: String = "",
  val revengeRequestBy: String = "",
  val revengeRequestFromName: String = "",
  val revengeStarterTurn: String = "",
  @ServerTimestamp val createdAt: Timestamp? = null,
  @ServerTimestamp val updatedAt: Timestamp? = null,
)

class OnlineRoomRepository(
  private val db: FirebaseFirestore,
  private val auth: FirebaseAuth = Firebase.auth,
) {
  constructor(
    context: Context
  ) : this(
    FirebaseFirestore.getInstance(
      context.applicationContext.getString(R.string.firestore_database_id)
    )
  )

  companion object {
    private val ROOM_CODE_REGEX = Regex("^[A-Z0-9]{6}$")
    private const val CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    private val VALID_COLORS = setOf("red", "blue", "green", "orange", "purple", "lilac", "pink", "teal", "gold")
    private val VALID_TONES = setOf("deep_horn", "classic_low", "warm_mid", "chime_dual", "arcade_sharp", "crystal_bell")
    private val VALID_STATUSES = setOf("waiting", "ready", "playing", "finished")
    private val VALID_PHASES = setOf("pick_cell", "question", "buzz_open", "answering", "resolved", "win")
    private val VALID_SKIP_STATUSES = setOf("", "pending", "rejected")
    private val VALID_QUICK_MSG_KEYS = setOf("", "ready", "gl", "nice", "hurry", "clap", "wow", "laugh", "gg")
    private val VALID_DIFFICULTY_MODES = setOf("1", "2", "3", "progressive")

    fun extractRoomCode(rawInput: String?): String? {
      if (rawInput.isNullOrBlank()) return null
      val trimmed = rawInput.trim()
      val queryMatch = Regex("[?&]room=([A-Za-z0-9]{6})").find(trimmed)
      if (queryMatch != null) return queryMatch.groupValues[1].uppercase()
      val pathMatch = Regex("room/([A-Za-z0-9]{6})").find(trimmed)
      if (pathMatch != null) return pathMatch.groupValues[1].uppercase()
      val upper = trimmed.uppercase()
      return if (ROOM_CODE_REGEX.matches(upper)) upper else null
    }
  }

  private fun requireUserId(): String {
    return auth.currentUser?.uid
      ?: throw IllegalStateException("يجب تسجيل الدخول بحساب Google لاستخدام اللعب أونلاين")
  }

  private fun displayNameFor(user: FirebaseUser): String {
    return (user.displayName?.takeIf { it.isNotBlank() }
      ?: user.email?.substringBefore("@")?.takeIf { it.isNotBlank() }
      ?: "لاعب")
      .trim()
      .take(60)
  }

  private val secureRandom = SecureRandom()

  private fun generateCode(): String {
    return (1..6).map { CODE_CHARS[secureRandom.nextInt(CODE_CHARS.length)] }.joinToString("")
  }

  fun observeRoom(roomCode: String): Flow<OnlineRoom?> = flow {
    val uid = requireUserId()
    val code = extractRoomCode(roomCode) ?: throw IllegalArgumentException("رمز غرفة غير صالح")
    val docRef = db.collection("rooms").document(code)
    val path = docRef.path
    emitAll(
      docRef
        .snapshots()
        .map { snapshot ->
          if (!snapshot.exists()) null
          else snapshot.toObject(OnlineRoom::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
        }
        .catch { error ->
          val firestoreError =
            generateSequence(error) { it.cause }
              .filterIsInstance<FirebaseFirestoreException>()
              .firstOrNull()
          if (firestoreError == null && error is CancellationException) throw error
          val exceptionToLog = firestoreError ?: (error as? Exception)
          if (exceptionToLog != null && auth.currentUser?.uid == uid) {
            handleFirestoreError(exceptionToLog, OperationType.GET, path)
          }
          throw error
        }
    )
  }

  suspend fun createRoom(
    user: FirebaseUser,
    redColor: String,
    blueColor: String,
    redTone: String,
    blueTone: String,
    boardSize: Int,
    totalRounds: Int = 1,
    difficultyMode: String = "progressive",
    customPlayerName: String = "",
  ): Result<String> {
    var lastPath = "rooms"
    return try {
      val uid = requireUserId()
      check(uid == user.uid) { "Signed-in user mismatch" }
      val hostName = customPlayerName.trim().take(24).ifBlank { displayNameFor(user) }
      var chosenCode: String? = null
      for (attempt in 0 until 5) {
        val candidate = generateCode()
        val ref = db.collection("rooms").document(candidate)
        lastPath = ref.path
        val snap = ref.get().await()
        if (!snap.exists()) {
          chosenCode = candidate
          break
        }
      }
      val roomCode = chosenCode ?: throw IllegalStateException("تعذّر توليد رمز غرفة فريد، حاول مجدداً")
      val docRef = db.collection("rooms").document(roomCode)
      lastPath = docRef.path

      val safeRedColor = if (redColor in VALID_COLORS) redColor else "purple"
      val safeBlueColor = if (blueColor in VALID_COLORS) blueColor else "lilac"
      val safeRedTone = if (redTone in VALID_TONES) redTone else "classic_low"
      val safeBlueTone = if (blueTone in VALID_TONES) blueTone else "crystal_bell"
      val safeBoardSize = boardSize.coerceIn(3, 7)
      val safeTotalRounds = totalRounds.coerceIn(1, 5)
      val safeDifficultyMode = if (difficultyMode in VALID_DIFFICULTY_MODES) difficultyMode else "progressive"

      val payload = mapOf(
        "roomCode" to roomCode,
        "hostUid" to uid,
        "hostName" to hostName,
        "memberUids" to listOf(uid),
        "status" to "waiting",
        "hostReady" to false,
        "guestReady" to false,
        "redName" to hostName,
        "blueName" to "بانتظار اللاعب الثاني",
        "redColor" to safeRedColor,
        "blueColor" to safeBlueColor,
        "redTone" to safeRedTone,
        "blueTone" to safeBlueTone,
        "boardSize" to safeBoardSize,
        "difficultyMode" to safeDifficultyMode,
        "totalRounds" to safeTotalRounds,
        "currentRound" to 1,
        "redRoundWins" to 0,
        "blueRoundWins" to 0,
        "gamePhase" to "pick_cell",
        "turn" to "red",
        "boardLetters" to emptyList<String>(),
        "boardOwners" to emptyList<String>(),
        "selectedR" to -1,
        "selectedC" to -1,
        "questionId" to "",
        "questionLetter" to "",
        "questionType" to "",
        "questionText" to "",
        "questionAnswer" to "",
        "buzzWinner" to "",
        "buzzOpenedAtMs" to 0L,
        "lockedRed" to false,
        "lockedBlue" to false,
        "redSkips" to 2,
        "blueSkips" to 2,
        "redCorrect" to 0,
        "blueCorrect" to 0,
        "answerRevealed" to false,
        "winnerTeam" to "",
        "winningPath" to emptyList<String>(),
        "matchStartedAtMs" to 0L,
        "questionStartedAtMs" to 0L,
        "skipRequestStatus" to "",
        "skipRequestBy" to "",
        "quickMsgId" to "",
        "quickMsgKey" to "",
        "quickMsgSender" to "",
        "quickMsgText" to "",
        "submittedAnswer" to "",
        "revengeRequestStatus" to "",
        "revengeRequestBy" to "",
        "revengeRequestFromName" to "",
        "revengeStarterTurn" to "",
        "createdAt" to FieldValue.serverTimestamp(),
        "updatedAt" to FieldValue.serverTimestamp(),
      )
      docRef.set(payload).await()
      Result.success(roomCode)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.CREATE, lastPath)
      Result.failure(e)
    }
  }

  suspend fun joinRoom(
    user: FirebaseUser,
    rawCodeOrLink: String,
    customPlayerName: String = "",
  ): Result<String> {
    val code = extractRoomCode(rawCodeOrLink)
      ?: return Result.failure(IllegalArgumentException("أدخل رمز غرفة صحيح مكوّن من 6 أحرف أو أرقام"))
    val docRef = db.collection("rooms").document(code)
    val docPath = docRef.path
    return try {
      val uid = requireUserId()
      check(uid == user.uid) { "Signed-in user mismatch" }
      val snapshot =
        try {
          docRef.get().await()
        } catch (fsEx: FirebaseFirestoreException) {
          if (fsEx.code == FirebaseFirestoreException.Code.PERMISSION_DENIED) {
            return Result.failure(IllegalStateException("هذه الغرفة لم تعد متاحة"))
          }
          throw fsEx
        }
      if (!snapshot.exists()) {
        return Result.failure(IllegalStateException("هذه الغرفة لم تعد متاحة"))
      }
      val existing = snapshot.toObject(OnlineRoom::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
        ?: return Result.failure(IllegalStateException("تعذّر قراءة بيانات الغرفة"))
      if (uid in existing.memberUids) {
        return Result.success(code)
      }
      if (existing.status != "waiting" || existing.guestUid != null) {
        return Result.failure(IllegalStateException("هذه الغرفة لم تعد متاحة"))
      }
      val guestName = customPlayerName.trim().take(24).ifBlank { displayNameFor(user) }
      try {
        docRef.update(
          mapOf(
            "guestUid" to uid,
            "guestName" to guestName,
            "memberUids" to listOf(existing.hostUid, uid),
            "status" to "ready",
            "blueName" to guestName,
            "updatedAt" to FieldValue.serverTimestamp(),
          )
        ).await()
      } catch (fsEx: FirebaseFirestoreException) {
        if (fsEx.code == FirebaseFirestoreException.Code.PERMISSION_DENIED) {
          return Result.failure(IllegalStateException("هذه الغرفة لم تعد متاحة"))
        }
        throw fsEx
      }
      Result.success(code)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.UPDATE, docPath)
      Result.failure(e)
    }
  }

  suspend fun syncRoomUpdates(roomCode: String, updatesJson: String): Result<Unit> {
    val code = extractRoomCode(roomCode)
      ?: return Result.failure(IllegalArgumentException("Invalid roomCode"))
    val docRef = db.collection("rooms").document(code)
    val docPath = docRef.path
    return try {
      requireUserId()
      val json = JSONObject(updatesJson)
      val payload = mutableMapOf<String, Any>()

      fun str(key: String, maxLen: Int): String? =
        if (json.has(key) && !json.isNull(key)) json.getString(key).take(maxLen) else null

      fun strList(key: String, maxItems: Int): List<String>? {
        if (!json.has(key) || json.isNull(key)) return null
        val arr = json.getJSONArray(key)
        val count = minOf(arr.length(), maxItems)
        return (0 until count).map { arr.optString(it, "") }
      }

      str("status", 20)?.takeIf { it in VALID_STATUSES }?.let { payload["status"] = it }
      if (json.has("hostReady")) payload["hostReady"] = json.getBoolean("hostReady")
      if (json.has("guestReady")) payload["guestReady"] = json.getBoolean("guestReady")
      str("redName", 60)?.trim()?.takeIf { it.isNotEmpty() }?.let { payload["redName"] = it }
      str("blueName", 60)?.trim()?.takeIf { it.isNotEmpty() }?.let { payload["blueName"] = it }
      str("redColor", 20)?.takeIf { it in VALID_COLORS }?.let { payload["redColor"] = it }
      str("blueColor", 20)?.takeIf { it in VALID_COLORS }?.let { payload["blueColor"] = it }
      str("redTone", 30)?.takeIf { it in VALID_TONES }?.let { payload["redTone"] = it }
      str("blueTone", 30)?.takeIf { it in VALID_TONES }?.let { payload["blueTone"] = it }
      if (json.has("boardSize")) payload["boardSize"] = json.getInt("boardSize").coerceIn(3, 7)
      str("difficultyMode", 20)?.takeIf { it in VALID_DIFFICULTY_MODES }?.let { payload["difficultyMode"] = it }
      if (json.has("totalRounds")) payload["totalRounds"] = json.getInt("totalRounds").coerceIn(1, 5)
      if (json.has("currentRound")) payload["currentRound"] = json.getInt("currentRound").coerceIn(1, 5)
      if (json.has("redRoundWins")) payload["redRoundWins"] = json.getInt("redRoundWins").coerceIn(0, 5)
      if (json.has("blueRoundWins")) payload["blueRoundWins"] = json.getInt("blueRoundWins").coerceIn(0, 5)
      str("gamePhase", 20)?.takeIf { it in VALID_PHASES }?.let { payload["gamePhase"] = it }
      str("turn", 10)?.takeIf { it == "red" || it == "blue" }?.let { payload["turn"] = it }
      strList("boardLetters", 49)
        ?.map { raw ->
          raw.replace(Regex("[<>\"'&]"), "").trim().take(4).ifEmpty { "أ" }
        }
        ?.let { payload["boardLetters"] = it }
      strList("boardOwners", 49)
        ?.map { own -> if (own == "red" || own == "blue") own else "" }
        ?.let { payload["boardOwners"] = it }
      if (json.has("selectedR")) payload["selectedR"] = json.getInt("selectedR").coerceIn(-1, 6)
      if (json.has("selectedC")) payload["selectedC"] = json.getInt("selectedC").coerceIn(-1, 6)
      str("questionId", 80)?.let { payload["questionId"] = it }
      str("questionLetter", 8)?.let { payload["questionLetter"] = it }
      str("questionType", 40)?.let { payload["questionType"] = it }
      str("questionText", 400)?.let { payload["questionText"] = it }
      str("questionAnswer", 160)?.let { payload["questionAnswer"] = it }
      str("buzzWinner", 10)?.takeIf { it == "" || it == "red" || it == "blue" }?.let { payload["buzzWinner"] = it }
      if (json.has("buzzOpenedAtMs")) payload["buzzOpenedAtMs"] = maxOf(0L, json.getLong("buzzOpenedAtMs"))
      if (json.has("lockedRed")) payload["lockedRed"] = json.getBoolean("lockedRed")
      if (json.has("lockedBlue")) payload["lockedBlue"] = json.getBoolean("lockedBlue")
      if (json.has("redSkips")) payload["redSkips"] = json.getInt("redSkips").coerceIn(0, 2)
      if (json.has("blueSkips")) payload["blueSkips"] = json.getInt("blueSkips").coerceIn(0, 2)
      if (json.has("redCorrect")) payload["redCorrect"] = json.getInt("redCorrect").coerceIn(0, 200)
      if (json.has("blueCorrect")) payload["blueCorrect"] = json.getInt("blueCorrect").coerceIn(0, 200)
      if (json.has("answerRevealed")) payload["answerRevealed"] = json.getBoolean("answerRevealed")
      str("winnerTeam", 10)?.takeIf { it == "" || it == "red" || it == "blue" }?.let { payload["winnerTeam"] = it }
      strList("winningPath", 49)
        ?.filter { Regex("^\\d{1,2},\\d{1,2}$").matches(it) }
        ?.let { payload["winningPath"] = it }
      if (json.has("matchStartedAtMs")) payload["matchStartedAtMs"] = maxOf(0L, json.getLong("matchStartedAtMs"))
      if (json.has("questionStartedAtMs")) payload["questionStartedAtMs"] = maxOf(0L, json.getLong("questionStartedAtMs"))
      str("skipRequestStatus", 16)?.takeIf { it in VALID_SKIP_STATUSES }?.let { payload["skipRequestStatus"] = it }
      str("skipRequestBy", 10)?.takeIf { it == "" || it == "red" || it == "blue" }?.let { payload["skipRequestBy"] = it }
      str("quickMsgId", 40)?.let { payload["quickMsgId"] = it }
      str("quickMsgKey", 32)?.takeIf { it in VALID_QUICK_MSG_KEYS }?.let { payload["quickMsgKey"] = it }
      str("quickMsgSender", 10)?.takeIf { it == "" || it == "red" || it == "blue" }?.let { payload["quickMsgSender"] = it }
      str("quickMsgText", 60)?.let { payload["quickMsgText"] = it }
      str("submittedAnswer", 160)?.let { payload["submittedAnswer"] = it }
      str("revengeRequestStatus", 16)?.takeIf { it in VALID_SKIP_STATUSES }?.let { payload["revengeRequestStatus"] = it }
      str("revengeRequestBy", 10)?.takeIf { it == "" || it == "red" || it == "blue" }?.let { payload["revengeRequestBy"] = it }
      str("revengeRequestFromName", 60)?.let { payload["revengeRequestFromName"] = it }
      str("revengeStarterTurn", 10)?.takeIf { it == "" || it == "red" || it == "blue" }?.let { payload["revengeStarterTurn"] = it }

      if (payload.isEmpty()) return Result.success(Unit)
      payload["updatedAt"] = FieldValue.serverTimestamp()
      docRef.update(payload).await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.UPDATE, docPath)
      Result.failure(e)
    }
  }

  suspend fun closeOrDeleteRoom(roomCode: String): Result<Unit> {
    val code = extractRoomCode(roomCode) ?: return Result.success(Unit)
    val docRef = db.collection("rooms").document(code)
    val docPath = docRef.path
    return try {
      val uid = requireUserId()
      val snap = docRef.get().await()
      if (!snap.exists()) return Result.success(Unit)
      val room = snap.toObject(OnlineRoom::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
      if (room != null && room.hostUid == uid && room.status == "waiting") {
        docRef.delete().await()
      } else if (room != null && uid in room.memberUids && room.status != "finished") {
        docRef.update(
          mapOf(
            "status" to "finished",
            "updatedAt" to FieldValue.serverTimestamp(),
          )
        ).await()
      }
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.WRITE, docPath)
      Result.failure(e)
    }
  }
}

@Keep
@IgnoreExtraProperties
data class QuestionReport(
  @DocumentId val id: String = "",
  val questionId: String = "",
  val questionLetter: String = "",
  val questionText: String = "",
  val reason: String = "other",
  val reasonLabel: String = "",
  val note: String = "",
  val deviceId: String = "",
  val reporterUid: String = "",
  val reviewed: Boolean = false,
  @ServerTimestamp val createdAt: Timestamp? = null,
)

class QuestionReportRepository(
  private val context: Context,
  private val db: FirebaseFirestore,
  private val auth: FirebaseAuth = Firebase.auth,
) {
  constructor(
    context: Context
  ) : this(
    context.applicationContext,
    FirebaseFirestore.getInstance(
      context.applicationContext.getString(R.string.firestore_database_id)
    ),
  )

  private val prefs by lazy {
    context.applicationContext.getSharedPreferences("letterhive_prefs", Context.MODE_PRIVATE)
  }

  companion object {
    const val ADMIN_EMAIL = "lwyrayd77@gmail.com"
    private const val MAX_REPORTS_PER_HOUR = 10
    private const val ONE_HOUR_MS = 3_600_000L
    private val REASON_LABELS = mapOf(
      "wrong_answer" to "الإجابة خاطئة",
      "ambiguous" to "السؤال غامض",
      "duplicate" to "السؤال مكرر",
      "inappropriate" to "غير مناسب",
      "other" to "سبب آخر",
    )
  }

  private fun getOrCreateDeviceId(): String {
    val existing = prefs.getString("report_device_id", null)
    if (!existing.isNullOrBlank() && existing.length >= 8) return existing.take(64)
    val generated = "dev_${java.util.UUID.randomUUID().toString().replace("-", "").take(24)}"
    prefs.edit().putString("report_device_id", generated).apply()
    return generated
  }

  private fun readRecentReportTimestamps(nowMs: Long): MutableList<Long> {
    val raw = prefs.getString("report_timestamps_json", "[]") ?: "[]"
    val list = mutableListOf<Long>()
    runCatching {
      val arr = JSONArray(raw)
      for (i in 0 until arr.length()) {
        val ts = arr.optLong(i, 0L)
        if (ts > 0L && nowMs - ts < ONE_HOUR_MS) {
          list.add(ts)
        }
      }
    }
    return list
  }

  private fun saveRecentReportTimestamps(list: List<Long>) {
    val arr = JSONArray()
    list.forEach { arr.put(it) }
    prefs.edit().putString("report_timestamps_json", arr.toString()).apply()
  }

  private fun requireVerifiedAdmin() {
    val user = auth.currentUser
    if (user == null || !user.isEmailVerified || !ADMIN_EMAIL.equals(user.email, ignoreCase = true)) {
      throw IllegalStateException("هذا القسم متاح لمشرف التطبيق فقط")
    }
  }

  suspend fun submitReport(
    questionId: String,
    questionLetter: String,
    questionText: String,
    reason: String,
    note: String = "",
  ): Result<Unit> {
    val nowMs = System.currentTimeMillis()
    val recent = readRecentReportTimestamps(nowMs)
    if (recent.size >= MAX_REPORTS_PER_HOUR) {
      return Result.failure(IllegalStateException("وصلت للحد الأقصى للبلاغات (10 في الساعة). حاول لاحقاً."))
    }

    val safeReason = if (reason in REASON_LABELS) reason else "other"
    val safeReasonLabel = REASON_LABELS[safeReason] ?: "سبب آخر"
    val safeQId = questionId.trim().ifEmpty { "q_unknown" }.take(80)
    val safeLetter = questionLetter.trim().ifEmpty { "؟" }.take(8)
    val safeText = questionText.trim().ifEmpty { "سؤال غير محدد" }.take(500)
    val safeNote = note.trim().take(300)
    val deviceId = getOrCreateDeviceId()
    val uid = auth.currentUser?.uid ?: ""
    val reportId = "rep_${java.util.UUID.randomUUID().toString().replace("-", "").take(20)}"
    val docRef = db.collection("question_reports").document(reportId)

    return try {
      val payload = mapOf(
        "questionId" to safeQId,
        "questionLetter" to safeLetter,
        "questionText" to safeText,
        "reason" to safeReason,
        "reasonLabel" to safeReasonLabel,
        "note" to safeNote,
        "deviceId" to deviceId,
        "reporterUid" to uid,
        "reviewed" to false,
        "createdAt" to FieldValue.serverTimestamp(),
      )
      docRef.set(payload).await()
      recent.add(nowMs)
      saveRecentReportTimestamps(recent)
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.CREATE, docRef.path)
      Result.failure(e)
    }
  }

  suspend fun fetchReportsForAdmin(): Result<List<QuestionReport>> {
    val colRef = db.collection("question_reports")
    return try {
      requireVerifiedAdmin()
      val snap = colRef
        .orderBy("createdAt", Query.Direction.DESCENDING)
        .limit(200)
        .get()
        .await()
      val list = snap.documents.mapNotNull { doc ->
        doc.toObject(QuestionReport::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
      }
      Result.success(list)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.LIST, colRef.path)
      Result.failure(e)
    }
  }

  suspend fun markReportReviewed(reportId: String, reviewed: Boolean): Result<Unit> {
    val safeId = reportId.trim()
    val docRef = db.collection("question_reports").document(safeId)
    return try {
      requireVerifiedAdmin()
      require(safeId.isNotEmpty() && safeId.length <= 128) { "Invalid reportId" }
      docRef.update(mapOf("reviewed" to reviewed)).await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.UPDATE, docRef.path)
      Result.failure(e)
    }
  }

  suspend fun deleteReport(reportId: String): Result<Unit> {
    val safeId = reportId.trim()
    val docRef = db.collection("question_reports").document(safeId)
    return try {
      requireVerifiedAdmin()
      require(safeId.isNotEmpty() && safeId.length <= 128) { "Invalid reportId" }
      docRef.delete().await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.DELETE, docRef.path)
      Result.failure(e)
    }
  }
}

class FeedbackAndErrorRepository(
  private val context: Context,
  private val db: FirebaseFirestore,
) {
  constructor(
    context: Context
  ) : this(
    context.applicationContext,
    FirebaseFirestore.getInstance(
      context.applicationContext.getString(R.string.firestore_database_id)
    ),
  )

  private val prefs by lazy {
    context.applicationContext.getSharedPreferences("letterhive_prefs", Context.MODE_PRIVATE)
  }

  companion object {
    private const val MAX_FEEDBACK_PER_HOUR = 5
    private const val MAX_ERRORS_PER_HOUR = 15
    private const val ONE_HOUR_MS = 3_600_000L
    private val VALID_FEEDBACK_TYPES = setOf("complaint", "suggestion", "bug")
    private val EMAIL_SCRUB_REGEX = Regex("[A-Za-z0-9._%+\\-]+@[A-Za-z0-9.\\-]+\\.[A-Za-z]{2,}")
    private val QUERY_SCRUB_REGEX = Regex("[?#][^\\s)]+")
  }

  private fun getOrCreateDeviceId(): String {
    val existing = prefs.getString("report_device_id", null)
    if (!existing.isNullOrBlank() && existing.length >= 8) return existing.take(64)
    val generated = "dev_${java.util.UUID.randomUUID().toString().replace("-", "").take(24)}"
    prefs.edit().putString("report_device_id", generated).apply()
    return generated
  }

  private fun readRecentTimestamps(key: String, nowMs: Long): MutableList<Long> {
    val raw = prefs.getString(key, "[]") ?: "[]"
    val list = mutableListOf<Long>()
    runCatching {
      val arr = JSONArray(raw)
      for (i in 0 until arr.length()) {
        val ts = arr.optLong(i, 0L)
        if (ts > 0L && nowMs - ts < ONE_HOUR_MS) {
          list.add(ts)
        }
      }
    }
    return list
  }

  private fun saveRecentTimestamps(key: String, list: List<Long>) {
    val arr = JSONArray()
    list.forEach { arr.put(it) }
    prefs.edit().putString(key, arr.toString()).apply()
  }

  suspend fun submitFeedback(
    type: String,
    text: String,
    contact: String = "",
  ): Result<Unit> {
    val safeType = type.trim()
    if (safeType !in VALID_FEEDBACK_TYPES) {
      return Result.failure(IllegalArgumentException("اختر نوع الرسالة أولاً"))
    }
    val safeText = text.trim()
    if (safeText.length < 3 || safeText.length > 500) {
      return Result.failure(IllegalArgumentException("يجب أن يكون النص بين 3 و 500 حرف"))
    }
    val safeContact = contact.trim().take(120)

    val nowMs = System.currentTimeMillis()
    val recent = readRecentTimestamps("feedback_timestamps_json", nowMs)
    if (recent.size >= MAX_FEEDBACK_PER_HOUR) {
      return Result.failure(IllegalStateException("وصلت للحد الأقصى للرسائل (5 في الساعة). حاول لاحقاً."))
    }

    val deviceId = getOrCreateDeviceId()
    val feedbackId = "fb_${java.util.UUID.randomUUID().toString().replace("-", "").take(20)}"
    val docRef = db.collection("feedback").document(feedbackId)

    return try {
      val payload = mutableMapOf<String, Any>(
        "type" to safeType,
        "text" to safeText,
        "deviceId" to deviceId,
        "status" to "new",
        "createdAt" to FieldValue.serverTimestamp(),
      )
      if (safeContact.isNotEmpty()) {
        payload["contact"] = safeContact
      }
      docRef.set(payload).await()
      recent.add(nowMs)
      saveRecentTimestamps("feedback_timestamps_json", recent)
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.CREATE, docRef.path)
      Result.failure(e)
    }
  }

  suspend fun logClientError(
    type: String,
    message: String,
    page: String,
  ): Result<Unit> {
    val nowMs = System.currentTimeMillis()
    val recent = readRecentTimestamps("client_error_timestamps_json", nowMs)
    if (recent.size >= MAX_ERRORS_PER_HOUR) {
      return Result.success(Unit)
    }

    val safeType = type.trim().ifEmpty { "js_error" }.take(60)
    val scrubbedMsg =
      message
        .replace(EMAIL_SCRUB_REGEX, "[email]")
        .replace(QUERY_SCRUB_REGEX, "")
        .trim()
        .ifEmpty { "Unknown error" }
        .take(300)
    val safePage = page.trim().ifEmpty { "unknown" }.take(60)
    val deviceId = getOrCreateDeviceId()
    val errorId = "err_${java.util.UUID.randomUUID().toString().replace("-", "").take(20)}"
    val docRef = db.collection("client_errors").document(errorId)

    return try {
      val payload = mapOf(
        "type" to safeType,
        "message" to scrubbedMsg,
        "page" to safePage,
        "deviceId" to deviceId,
        "createdAt" to FieldValue.serverTimestamp(),
      )
      docRef.set(payload).await()
      recent.add(nowMs)
      saveRecentTimestamps("client_error_timestamps_json", recent)
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.CREATE, docRef.path)
      Result.failure(e)
    }
  }
}

internal fun FirebaseAuth.authStateFlow(): Flow<FirebaseUser?> = callbackFlow {
  val listener = FirebaseAuth.AuthStateListener { auth -> trySend(auth.currentUser) }
  addAuthStateListener(listener)
  awaitClose { removeAuthStateListener(listener) }
}

object GoogleAuthHelper {
  fun attemptAutoSignIn(
    context: Context,
    credentialManager: CredentialManager,
    onAuthSuccess: () -> Unit,
    onUnauthenticated: () -> Unit,
    scope: CoroutineScope,
  ) = com.example.auth.AuthGateway.attemptAutoSignIn(
    context = context,
    credentialManager = credentialManager,
    onAuthSuccess = onAuthSuccess,
    onUnauthenticated = onUnauthenticated,
    scope = scope,
  )

  fun onGoogleSignInClicked(
    context: Context,
    credentialManager: CredentialManager,
    onAuthSuccess: () -> Unit,
    onAuthError: (String) -> Unit,
    scope: CoroutineScope,
    onAuthCancelled: () -> Unit = {},
  ) = com.example.auth.AuthGateway.signInWithGoogle(
    context = context,
    credentialManager = credentialManager,
    onAuthSuccess = onAuthSuccess,
    onAuthError = onAuthError,
    scope = scope,
    onAuthCancelled = onAuthCancelled,
  )

  fun signOut(
    credentialManager: CredentialManager,
    scope: CoroutineScope,
    onSignOutComplete: () -> Unit = {},
  ) = com.example.auth.AuthGateway.signOut(
    credentialManager = credentialManager,
    scope = scope,
    onSignOutComplete = onSignOutComplete,
  )

  suspend fun deleteSignedInAccount(
    context: Context,
    credentialManager: CredentialManager,
    activeRoomCode: String?,
    userProfileRepository: UserProfileRepository,
    onlineRoomRepository: OnlineRoomRepository,
  ): Result<Unit> = com.example.auth.AuthGateway.deleteSignedInAccount(
    context = context,
    credentialManager = credentialManager,
    activeRoomCode = activeRoomCode,
    userProfileRepository = userProfileRepository,
    onlineRoomRepository = onlineRoomRepository,
  )
}
