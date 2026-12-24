package com.example.data

import android.content.Context
import androidx.annotation.Keep
import com.example.R
import com.google.firebase.Firebase
import com.google.firebase.Timestamp
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.auth
import com.google.firebase.firestore.DocumentId
import com.google.firebase.firestore.DocumentSnapshot
import com.google.firebase.firestore.FieldValue
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.FirebaseFirestoreException
import com.google.firebase.firestore.IgnoreExtraProperties
import com.google.firebase.firestore.ServerTimestamp
import com.google.firebase.firestore.snapshots
import java.security.SecureRandom
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.emitAll
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.tasks.await
import org.json.JSONArray
import org.json.JSONObject

@Keep
@IgnoreExtraProperties
data class PresenterRoom(
  @DocumentId val id: String = "",
  val roomCode: String = "",
  val hostUid: String = "",
  val hostName: String = "",
  val status: String = "lobby",
  val presenceMode: String = "present",
  val foulPenaltyEnabled: Boolean = true,
  val autoOpenBuzzer: Boolean = true,
  val allowMidGameJoin: Boolean = false,
  val memberUids: List<String> = emptyList(),
  val redPlayerUids: List<String> = emptyList(),
  val bluePlayerUids: List<String> = emptyList(),
  val playerNames: List<String> = emptyList(),
  val kickedUids: List<String> = emptyList(),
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
  val turn: String = "red",
  val boardLetters: List<String> = emptyList(),
  val boardOwners: List<String> = emptyList(),
  val selectedR: Int = -1,
  val selectedC: Int = -1,
  val questionState: String = "pick_cell",
  val buzzToken: String = "",
  val questionLetter: String = "",
  val questionType: String = "",
  val publicQuestionText: String = "",
  val revealedAnswer: String = "",
  val revealedSubmittedAnswer: String = "",
  val revealedSubmittedName: String = "",
  val firstBuzzUid: String = "",
  val firstBuzzName: String = "",
  val firstBuzzTeam: String = "",
  val firstBuzzAtMs: Long = 0L,
  val buzzOpenedAtMs: Long = 0L,
  val answerDeadlineMs: Long = 0L,
  val lockedRed: Boolean = false,
  val lockedBlue: Boolean = false,
  val redCorrect: Int = 0,
  val blueCorrect: Int = 0,
  val winnerTeam: String = "",
  val winningPath: List<String> = emptyList(),
  val matchStartedAtMs: Long = 0L,
  val hostReady: Boolean = false,
  @ServerTimestamp val createdAt: Timestamp? = null,
  @ServerTimestamp val updatedAt: Timestamp? = null,
  val expireAt: Timestamp? = null,
)

@Keep
@IgnoreExtraProperties
data class PresenterHostState(
  @DocumentId val id: String = "",
  val hostUid: String = "",
  val questionId: String = "",
  val questionLetter: String = "",
  val questionType: String = "",
  val questionText: String = "",
  val questionAnswer: String = "",
  val questionAlts: List<String> = emptyList(),
  @ServerTimestamp val updatedAt: Timestamp? = null,
)

@Keep
@IgnoreExtraProperties
data class PresenterPlayer(
  @DocumentId val id: String = "",
  val uid: String = "",
  val name: String = "",
  val team: String = "red",
  val connected: Boolean = true,
  val foulUntilMs: Long = 0L,
  val kicked: Boolean = false,
  val ready: Boolean = false,
  @ServerTimestamp val joinedAt: Timestamp? = null,
  @ServerTimestamp val lastSeenAt: Timestamp? = null,
)

@Keep
@IgnoreExtraProperties
data class PresenterSubmission(
  @DocumentId val id: String = "",
  val uid: String = "",
  val playerName: String = "",
  val team: String = "red",
  val buzzToken: String = "",
  val answerText: String = "",
  @ServerTimestamp val submittedAt: Timestamp? = null,
)

class PresenterRoomRepository(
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
    const val CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
    private const val MAX_OPEN_ROOMS_PER_HOST = 3
    private const val STALE_ROOM_AGE_MS = 4 * 60 * 60 * 1000L
    private const val ROOM_TTL_MS = 24 * 60 * 60 * 1000L
    private const val CLOSED_ROOM_TTL_MS = 60 * 60 * 1000L
    private val VALID_CODE_REGEX = Regex("^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$")
    private val VALID_NAME_REGEX = Regex("^[\\p{IsArabic}a-zA-Z0-9 _-]+$")
    private val HAS_LETTER_OR_DIGIT_REGEX = Regex(".*[\\p{IsArabic}a-zA-Z0-9].*")
    private val VALID_COLORS = setOf("red", "blue", "green", "orange", "purple", "lilac", "pink", "teal", "gold")
    private val VALID_TONES = setOf("deep_horn", "classic_low", "warm_mid", "chime_dual", "arcade_sharp", "crystal_bell")
    private val VALID_BOARD_SIZES = setOf(3, 4, 5, 7)
    private val VALID_STATUSES = setOf("lobby", "setup", "playing", "paused", "closed")
    private val VALID_PRESENCE_MODES = setOf("present", "absent")
    private val VALID_QUESTION_STATES = setOf("pick_cell", "reading", "buzz_open", "answering", "resolved", "win")
    private val VALID_DIFFICULTY = setOf("1", "2", "3", "progressive")

    fun extractPresenterRoomCode(rawInput: String?): String? {
      if (rawInput.isNullOrBlank()) return null
      val trimmed = rawInput.trim()
      val queryMatch = Regex("[?&]p_room=([A-Za-z0-9]{6})").find(trimmed)
      if (queryMatch != null) {
        val candidate = queryMatch.groupValues[1].uppercase()
        return if (VALID_CODE_REGEX.matches(candidate)) candidate else null
      }
      val pathMatch = Regex("presenter/([A-Za-z0-9]{6})").find(trimmed)
      if (pathMatch != null) {
        val candidate = pathMatch.groupValues[1].uppercase()
        return if (VALID_CODE_REGEX.matches(candidate)) candidate else null
      }
      val upper = trimmed.uppercase()
      return if (VALID_CODE_REGEX.matches(upper)) upper else null
    }

    fun sanitizePlayerName(raw: String): String {
      return raw.trim().replace(Regex("\\s+"), " ")
    }

    fun isValidPlayerName(name: String): Boolean {
      if (name.length !in 2..20) return false
      return VALID_NAME_REGEX.matches(name) && HAS_LETTER_OR_DIGIT_REGEX.matches(name)
    }
  }

  private val secureRandom = SecureRandom()

  private fun generateRoomCode(): String {
    return (1..6).map { CODE_CHARS[secureRandom.nextInt(CODE_CHARS.length)] }.joinToString("")
  }

  private fun requireUid(): String {
    return auth.currentUser?.uid
      ?: throw IllegalStateException("يتطلب هذا الإجراء مصادقة نشطة")
  }

  private fun displayNameFor(user: FirebaseUser): String {
    return (user.displayName?.takeIf { it.isNotBlank() }
      ?: user.email?.substringBefore("@")?.takeIf { it.isNotBlank() }
      ?: "المقدّم")
      .trim()
      .take(60)
  }

  fun observeRoom(roomCode: String): Flow<PresenterRoom?> = flow {
    val uid = requireUid()
    val code = extractPresenterRoomCode(roomCode) ?: throw IllegalArgumentException("رمز الغرفة غير صالح")
    val docRef = db.collection("presenter_rooms").document(code)
    emitAll(
      docRef
        .snapshots()
        .map { snapshot ->
          if (!snapshot.exists()) null
          else snapshot.toObject(PresenterRoom::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
        }
        .catch { error ->
          val firestoreError = generateSequence(error) { it.cause }
            .filterIsInstance<FirebaseFirestoreException>()
            .firstOrNull()
          if (firestoreError == null && error is CancellationException) throw error
          if (firestoreError != null && auth.currentUser?.uid == uid) {
            handleFirestoreError(firestoreError, OperationType.GET, docRef.path)
          }
          throw error
        }
    )
  }

  fun observePlayers(roomCode: String): Flow<List<PresenterPlayer>> = flow {
    val uid = requireUid()
    val code = extractPresenterRoomCode(roomCode) ?: throw IllegalArgumentException("رمز الغرفة غير صالح")
    val colRef = db.collection("presenter_rooms").document(code).collection("players")
    emitAll(
      colRef
        .snapshots()
        .map { snapshot ->
          snapshot.documents.mapNotNull { doc ->
            doc.toObject(PresenterPlayer::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
          }
        }
        .catch { error ->
          val firestoreError = generateSequence(error) { it.cause }
            .filterIsInstance<FirebaseFirestoreException>()
            .firstOrNull()
          if (firestoreError == null && error is CancellationException) throw error
          if (firestoreError != null && auth.currentUser?.uid == uid) {
            handleFirestoreError(firestoreError, OperationType.LIST, colRef.path)
          }
          throw error
        }
    )
  }

  fun observeHostState(roomCode: String): Flow<PresenterHostState?> = flow {
    val uid = requireUid()
    val code = extractPresenterRoomCode(roomCode) ?: throw IllegalArgumentException("رمز الغرفة غير صالح")
    val docRef = db.collection("presenter_rooms").document(code).collection("private").document("host_state")
    emitAll(
      docRef
        .snapshots()
        .map { snapshot ->
          if (!snapshot.exists()) null
          else snapshot.toObject(PresenterHostState::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
        }
        .catch { error ->
          val firestoreError = generateSequence(error) { it.cause }
            .filterIsInstance<FirebaseFirestoreException>()
            .firstOrNull()
          if (firestoreError == null && error is CancellationException) throw error
          if (firestoreError != null && auth.currentUser?.uid == uid) {
            handleFirestoreError(firestoreError, OperationType.GET, docRef.path)
          }
          throw error
        }
    )
  }

  fun observeSubmissions(roomCode: String): Flow<List<PresenterSubmission>> = flow {
    val uid = requireUid()
    val code = extractPresenterRoomCode(roomCode) ?: throw IllegalArgumentException("رمز الغرفة غير صالح")
    val colRef = db.collection("presenter_rooms").document(code).collection("submissions")
    emitAll(
      colRef
        .snapshots()
        .map { snapshot ->
          snapshot.documents.mapNotNull { doc ->
            doc.toObject(PresenterSubmission::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
          }
        }
        .catch { error ->
          val firestoreError = generateSequence(error) { it.cause }
            .filterIsInstance<FirebaseFirestoreException>()
            .firstOrNull()
          if (firestoreError == null && error is CancellationException) throw error
          if (firestoreError != null && auth.currentUser?.uid == uid) {
            handleFirestoreError(firestoreError, OperationType.LIST, colRef.path)
          }
          throw error
        }
    )
  }

  private suspend fun deleteRoomSubcollections(roomCode: String) {
    val roomRef = db.collection("presenter_rooms").document(roomCode)
    // /private forbids list in rules, so delete host_state directly while parent doc exists
    runCatching { roomRef.collection("private").document("host_state").delete().await() }

    for (subName in listOf("players", "submissions")) {
      val snap = runCatching { roomRef.collection(subName).get().await() }.getOrNull() ?: continue
      if (snap.documents.isEmpty()) continue
      for (chunk in snap.documents.chunked(400)) {
        val batch = db.batch()
        for (doc in chunk) {
          batch.delete(doc.reference)
        }
        runCatching { batch.commit().await() }
      }
    }
  }

  private suspend fun cleanupAndCheckHostQuota(hostUid: String) {
    val hostedCol = db.collection("users").document(hostUid).collection("hosted_presenter_rooms")
    val snap = hostedCol.get().await()
    val nowMs = System.currentTimeMillis()
    var activeCount = 0
    for (doc in snap.documents) {
      val code = doc.id
      val createdAtMs = doc.getTimestamp("createdAt")?.toDate()?.time ?: 0L
      val roomRef = db.collection("presenter_rooms").document(code)
      val roomSnap = runCatching { roomRef.get().await() }.getOrNull()
      val room = roomSnap?.toObject(PresenterRoom::class.java)
      val updatedMs = room?.updatedAt?.toDate()?.time ?: createdAtMs
      val isStale = roomSnap == null || !roomSnap.exists() || room == null ||
        room.status == "closed" || (updatedMs > 0L && nowMs - updatedMs > STALE_ROOM_AGE_MS)
      if (isStale) {
        if (roomSnap != null && roomSnap.exists() && room?.hostUid == hostUid) {
          deleteRoomSubcollections(code)
          runCatching { roomRef.delete().await() }
        }
        runCatching { doc.reference.delete().await() }
      } else {
        activeCount++
      }
    }
    if (activeCount >= MAX_OPEN_ROOMS_PER_HOST) {
      throw IllegalStateException("لديك $MAX_OPEN_ROOMS_PER_HOST غرف مقدّم مفتوحة حالياً. أغلق إحداها قبل إنشاء غرفة جديدة.")
    }
  }

  suspend fun createRoom(
    user: FirebaseUser,
    redColor: String,
    blueColor: String,
    redTone: String,
    blueTone: String,
    redName: String,
    blueName: String,
    boardSize: Int,
    totalRounds: Int,
    difficultyMode: String,
    presenceMode: String,
    foulPenaltyEnabled: Boolean,
    autoOpenBuzzer: Boolean,
  ): Result<String> {
    var lastPath = "presenter_rooms"
    return try {
      val uid = requireUid()
      check(uid == user.uid && !user.isAnonymous) { "يتطلب إنشاء غرفة المقدّم تسجيل الدخول بحساب Google" }

      cleanupAndCheckHostQuota(uid)

      var chosenCode: String? = null
      for (attempt in 0 until 6) {
        val candidate = generateRoomCode()
        val ref = db.collection("presenter_rooms").document(candidate)
        lastPath = ref.path
        val snap =
          try {
            ref.get().await()
          } catch (fsEx: FirebaseFirestoreException) {
            if (fsEx.code == FirebaseFirestoreException.Code.PERMISSION_DENIED) continue
            throw fsEx
          }
        if (!snap.exists()) {
          chosenCode = candidate
          break
        }
      }
      val roomCode = chosenCode ?: throw IllegalStateException("تعذّر توليد رمز غرفة فريد، حاول مجدداً")
      val docRef = db.collection("presenter_rooms").document(roomCode)
      val hostedRef = db.collection("users").document(uid).collection("hosted_presenter_rooms").document(roomCode)
      lastPath = docRef.path

      val safeRedColor = if (redColor in VALID_COLORS) redColor else "purple"
      val safeBlueColor = if (blueColor in VALID_COLORS) blueColor else "lilac"
      val safeRedTone = if (redTone in VALID_TONES) redTone else "classic_low"
      val safeBlueTone = if (blueTone in VALID_TONES) blueTone else "crystal_bell"
      val safeBoardSize = if (boardSize in VALID_BOARD_SIZES) boardSize else 5
      val safeRounds = totalRounds.coerceIn(1, 5)
      val safeDifficulty = if (difficultyMode in VALID_DIFFICULTY) difficultyMode else "progressive"
      val safePresence = if (presenceMode in VALID_PRESENCE_MODES) presenceMode else "present"
      val safeRedName = redName.trim().ifBlank { "الفريق الأول" }.take(60)
      val safeBlueName = blueName.trim().ifBlank { "الفريق الثاني" }.take(60)
      val hostName = displayNameFor(user)

      val payload = mapOf(
        "roomCode" to roomCode,
        "hostUid" to uid,
        "hostName" to hostName,
        "status" to "lobby",
        "presenceMode" to safePresence,
        "foulPenaltyEnabled" to foulPenaltyEnabled,
        "autoOpenBuzzer" to autoOpenBuzzer,
        "allowMidGameJoin" to false,
        "memberUids" to listOf(uid),
        "redPlayerUids" to emptyList<String>(),
        "bluePlayerUids" to emptyList<String>(),
        "playerNames" to emptyList<String>(),
        "kickedUids" to emptyList<String>(),
        "redName" to safeRedName,
        "blueName" to safeBlueName,
        "redColor" to safeRedColor,
        "blueColor" to safeBlueColor,
        "redTone" to safeRedTone,
        "blueTone" to safeBlueTone,
        "boardSize" to safeBoardSize,
        "difficultyMode" to safeDifficulty,
        "totalRounds" to safeRounds,
        "currentRound" to 1,
        "redRoundWins" to 0,
        "blueRoundWins" to 0,
        "turn" to "red",
        "boardLetters" to emptyList<String>(),
        "boardOwners" to emptyList<String>(),
        "selectedR" to -1,
        "selectedC" to -1,
        "questionState" to "pick_cell",
        "buzzToken" to "",
        "questionLetter" to "",
        "questionType" to "",
        "publicQuestionText" to "",
        "revealedAnswer" to "",
        "revealedSubmittedAnswer" to "",
        "revealedSubmittedName" to "",
        "firstBuzzUid" to "",
        "firstBuzzName" to "",
        "firstBuzzTeam" to "",
        "firstBuzzAtMs" to 0L,
        "buzzOpenedAtMs" to 0L,
        "answerDeadlineMs" to 0L,
        "lockedRed" to false,
        "lockedBlue" to false,
        "redCorrect" to 0,
        "blueCorrect" to 0,
        "winnerTeam" to "",
        "winningPath" to emptyList<String>(),
        "matchStartedAtMs" to 0L,
        "hostReady" to false,
        "createdAt" to FieldValue.serverTimestamp(),
        "updatedAt" to FieldValue.serverTimestamp(),
        "expireAt" to Timestamp(Date(System.currentTimeMillis() + ROOM_TTL_MS)),
      )
      val hostedMeta = mapOf(
        "roomCode" to roomCode,
        "createdAt" to FieldValue.serverTimestamp(),
      )
      val batch = db.batch()
      batch.set(docRef, payload)
      batch.set(hostedRef, hostedMeta)
      batch.commit().await()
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
    rawNickname: String,
    preferredTeam: String = "auto",
  ): Result<String> {
    val code = extractPresenterRoomCode(rawCodeOrLink)
      ?: return Result.failure(IllegalArgumentException("أدخل رمز غرفة صحيح مكوّن من 6 أحرف"))
    val docRef = db.collection("presenter_rooms").document(code)
    return try {
      val uid = requireUid()
      check(uid == user.uid) { "Signed-in user mismatch" }
      val cleanName = sanitizePlayerName(rawNickname)
      for (attempt in 0..1) {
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
        val room = snapshot.toObject(PresenterRoom::class.java, DocumentSnapshot.ServerTimestampBehavior.ESTIMATE)
          ?: return Result.failure(IllegalStateException("تعذّر قراءة بيانات الغرفة"))
        if (room.status == "closed") {
          return Result.failure(IllegalStateException("هذه الغرفة لم تعد متاحة"))
        }
        if (uid in room.kickedUids) {
          return Result.failure(IllegalStateException("تم استبعادك من هذه الغرفة"))
        }
        // Host or existing player reconnecting preserves identity/team
        if (uid in room.memberUids) {
          if (uid != room.hostUid) {
            val playerDocRef = docRef.collection("players").document(uid)
            runCatching {
              val pSnap = playerDocRef.get().await()
              if (pSnap.exists()) {
                playerDocRef.update(
                  mapOf(
                    "connected" to true,
                    "lastSeenAt" to FieldValue.serverTimestamp(),
                  )
                ).await()
              } else if (uid in room.redPlayerUids || uid in room.bluePlayerUids) {
                val existingTeam = if (uid in room.bluePlayerUids) "blue" else "red"
                val matchedName =
                  cleanName.takeIf { it in room.playerNames }
                    ?: room.playerNames.firstOrNull()
                    ?: "لاعب"
                playerDocRef.set(
                  mapOf(
                    "uid" to uid,
                    "name" to matchedName,
                    "team" to existingTeam,
                    "connected" to true,
                    "foulUntilMs" to 0L,
                    "kicked" to false,
                    "ready" to false,
                    "joinedAt" to FieldValue.serverTimestamp(),
                    "lastSeenAt" to FieldValue.serverTimestamp(),
                  )
                ).await()
              }
            }
          }
          return Result.success(code)
        }
        if (room.status != "lobby" && !room.allowMidGameJoin) {
          return Result.failure(IllegalStateException("الانضمام مغلق بعد بدء المباراة حتى يفتحه المقدّم"))
        }
        if (room.redPlayerUids.size >= 3 && room.bluePlayerUids.size >= 3) {
          return Result.failure(IllegalStateException("الغرفة ممتلئة"))
        }
        if (!isValidPlayerName(cleanName)) {
          return Result.failure(IllegalArgumentException("يجب أن يكون الاسم بين حرفين و20 حرفاً بدون رموز غريبة"))
        }
        if (room.playerNames.any { it.trim().equals(cleanName, ignoreCase = true) }) {
          return Result.failure(IllegalArgumentException("هذا الاسم مستخدم داخل الغرفة، اختر اسماً آخر"))
        }
        val chosenTeam = when {
          preferredTeam == "red" && room.redPlayerUids.size < 3 -> "red"
          preferredTeam == "blue" && room.bluePlayerUids.size < 3 -> "blue"
          room.redPlayerUids.size <= room.bluePlayerUids.size && room.redPlayerUids.size < 3 -> "red"
          room.bluePlayerUids.size < 3 -> "blue"
          else -> return Result.failure(IllegalStateException("الغرفة ممتلئة"))
        }
        val newRed = if (chosenTeam == "red") room.redPlayerUids + uid else room.redPlayerUids
        val newBlue = if (chosenTeam == "blue") room.bluePlayerUids + uid else room.bluePlayerUids

        val batch = db.batch()
        batch.update(
          docRef,
          mapOf(
            "memberUids" to (room.memberUids + uid),
            "redPlayerUids" to newRed,
            "bluePlayerUids" to newBlue,
            "playerNames" to (room.playerNames + cleanName),
            "updatedAt" to FieldValue.serverTimestamp(),
          ),
        )
        batch.set(
          docRef.collection("players").document(uid),
          mapOf(
            "uid" to uid,
            "name" to cleanName,
            "team" to chosenTeam,
            "connected" to true,
            "foulUntilMs" to 0L,
            "kicked" to false,
            "ready" to false,
            "joinedAt" to FieldValue.serverTimestamp(),
            "lastSeenAt" to FieldValue.serverTimestamp(),
          ),
        )
        try {
          batch.commit().await()
          return Result.success(code)
        } catch (fsEx: FirebaseFirestoreException) {
          if (fsEx.code == FirebaseFirestoreException.Code.PERMISSION_DENIED) {
            if (attempt == 0) continue
            return Result.failure(IllegalStateException("تعذّر الانضمام الآن، تحقق من الاسم أو حالة الغرفة وحاول مجدداً"))
          }
          throw fsEx
        }
      }
      Result.failure(IllegalStateException("تعذّر الانضمام الآن، حاول مجدداً"))
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.UPDATE, docRef.path)
      Result.failure(e)
    }
  }

  suspend fun syncHostRoomJson(roomCode: String, updatesJson: String): Result<Unit> {
    val code = extractPresenterRoomCode(roomCode)
      ?: return Result.failure(IllegalArgumentException("Invalid presenter roomCode"))
    val docRef = db.collection("presenter_rooms").document(code)
    return try {
      requireUid()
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
      str("presenceMode", 20)?.takeIf { it in VALID_PRESENCE_MODES }?.let { payload["presenceMode"] = it }
      if (json.has("foulPenaltyEnabled")) payload["foulPenaltyEnabled"] = json.getBoolean("foulPenaltyEnabled")
      if (json.has("autoOpenBuzzer")) payload["autoOpenBuzzer"] = json.getBoolean("autoOpenBuzzer")
      if (json.has("allowMidGameJoin")) payload["allowMidGameJoin"] = json.getBoolean("allowMidGameJoin")
      str("redName", 60)?.trim()?.takeIf { it.isNotEmpty() }?.let { payload["redName"] = it }
      str("blueName", 60)?.trim()?.takeIf { it.isNotEmpty() }?.let { payload["blueName"] = it }
      str("redColor", 20)?.takeIf { it in VALID_COLORS }?.let { payload["redColor"] = it }
      str("blueColor", 20)?.takeIf { it in VALID_COLORS }?.let { payload["blueColor"] = it }
      str("redTone", 30)?.takeIf { it in VALID_TONES }?.let { payload["redTone"] = it }
      str("blueTone", 30)?.takeIf { it in VALID_TONES }?.let { payload["blueTone"] = it }
      if (json.has("boardSize")) {
        val bs = json.getInt("boardSize")
        if (bs in VALID_BOARD_SIZES) payload["boardSize"] = bs
      }
      str("difficultyMode", 20)?.takeIf { it in VALID_DIFFICULTY }?.let { payload["difficultyMode"] = it }
      if (json.has("totalRounds")) payload["totalRounds"] = json.getInt("totalRounds").coerceIn(1, 5)
      if (json.has("currentRound")) payload["currentRound"] = json.getInt("currentRound").coerceIn(1, 5)
      if (json.has("redRoundWins")) payload["redRoundWins"] = json.getInt("redRoundWins").coerceIn(0, 5)
      if (json.has("blueRoundWins")) payload["blueRoundWins"] = json.getInt("blueRoundWins").coerceIn(0, 5)
      str("turn", 10)?.takeIf { it == "red" || it == "blue" }?.let { payload["turn"] = it }
      strList("boardLetters", 49)
        ?.map { raw -> raw.replace(Regex("[<>\"'&]"), "").trim().take(4).ifEmpty { "أ" } }
        ?.let { payload["boardLetters"] = it }
      strList("boardOwners", 49)
        ?.map { own -> if (own == "red" || own == "blue") own else "" }
        ?.let { payload["boardOwners"] = it }
      if (json.has("selectedR")) payload["selectedR"] = json.getInt("selectedR").coerceIn(-1, 6)
      if (json.has("selectedC")) payload["selectedC"] = json.getInt("selectedC").coerceIn(-1, 6)
      str("questionState", 24)?.takeIf { it in VALID_QUESTION_STATES }?.let { payload["questionState"] = it }
      str("buzzToken", 48)?.let { payload["buzzToken"] = it }
      str("questionLetter", 8)?.let { payload["questionLetter"] = it }
      str("questionType", 40)?.let { payload["questionType"] = it }
      str("publicQuestionText", 400)?.let { payload["publicQuestionText"] = it }
      str("revealedAnswer", 160)?.let { payload["revealedAnswer"] = it }
      str("revealedSubmittedAnswer", 60)?.let { payload["revealedSubmittedAnswer"] = it }
      str("revealedSubmittedName", 20)?.let { payload["revealedSubmittedName"] = it }
      str("firstBuzzUid", 128)?.let { payload["firstBuzzUid"] = it }
      str("firstBuzzName", 20)?.let { payload["firstBuzzName"] = it }
      str("firstBuzzTeam", 10)?.takeIf { it == "" || it == "red" || it == "blue" }?.let { payload["firstBuzzTeam"] = it }
      if (json.has("firstBuzzAtMs")) payload["firstBuzzAtMs"] = maxOf(0L, json.getLong("firstBuzzAtMs"))
      if (json.has("buzzOpenedAtMs")) payload["buzzOpenedAtMs"] = maxOf(0L, json.getLong("buzzOpenedAtMs"))
      if (json.has("answerDeadlineMs")) payload["answerDeadlineMs"] = maxOf(0L, json.getLong("answerDeadlineMs"))
      if (json.has("lockedRed")) payload["lockedRed"] = json.getBoolean("lockedRed")
      if (json.has("lockedBlue")) payload["lockedBlue"] = json.getBoolean("lockedBlue")
      if (json.has("redCorrect")) payload["redCorrect"] = json.getInt("redCorrect").coerceIn(0, 200)
      if (json.has("blueCorrect")) payload["blueCorrect"] = json.getInt("blueCorrect").coerceIn(0, 200)
      str("winnerTeam", 10)?.takeIf { it == "" || it == "red" || it == "blue" }?.let { payload["winnerTeam"] = it }
      strList("winningPath", 49)
        ?.filter { Regex("^\\d{1,2},\\d{1,2}$").matches(it) }
        ?.let { payload["winningPath"] = it }
      if (json.has("matchStartedAtMs")) payload["matchStartedAtMs"] = maxOf(0L, json.getLong("matchStartedAtMs"))
      if (json.has("hostReady")) payload["hostReady"] = json.getBoolean("hostReady")

      if (payload.isEmpty()) return Result.success(Unit)
      payload["updatedAt"] = FieldValue.serverTimestamp()
      docRef.update(payload).await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.UPDATE, docRef.path)
      Result.failure(e)
    }
  }

  suspend fun savePrivateHostQuestion(roomCode: String, jsonStr: String): Result<Unit> {
    val code = extractPresenterRoomCode(roomCode)
      ?: return Result.failure(IllegalArgumentException("Invalid roomCode"))
    val docRef = db.collection("presenter_rooms").document(code).collection("private").document("host_state")
    return try {
      val uid = requireUid()
      val json = JSONObject(jsonStr)
      val altsArr = json.optJSONArray("questionAlts") ?: JSONArray()
      val altsList = (0 until minOf(altsArr.length(), 10))
        .mapNotNull { altsArr.optString(it, "").take(160).takeIf { s -> s.isNotBlank() } }
      val payload = mapOf(
        "hostUid" to uid,
        "questionId" to json.optString("questionId", "").take(80),
        "questionLetter" to json.optString("questionLetter", "").take(8),
        "questionType" to json.optString("questionType", "").take(40),
        "questionText" to json.optString("questionText", "").take(400),
        "questionAnswer" to json.optString("questionAnswer", "").take(160),
        "questionAlts" to altsList,
        "updatedAt" to FieldValue.serverTimestamp(),
      )
      docRef.set(payload).await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.WRITE, docRef.path)
      Result.failure(e)
    }
  }

  suspend fun movePlayerTeam(roomCode: String, targetUid: String, targetTeam: String): Result<Unit> {
    val code = extractPresenterRoomCode(roomCode)
      ?: return Result.failure(IllegalArgumentException("Invalid roomCode"))
    val docRef = db.collection("presenter_rooms").document(code)
    val safeTeam = if (targetTeam == "blue") "blue" else "red"
    return try {
      val uid = requireUid()
      val room = docRef.get().await().toObject(PresenterRoom::class.java)
        ?: return Result.failure(IllegalStateException("الغرفة غير موجودة"))
      check(room.hostUid == uid) { "المقدّم فقط يملك صلاحية نقل اللاعبين" }
      if (targetUid !in room.memberUids || targetUid == uid) return Result.success(Unit)
      val withoutRed = room.redPlayerUids.filter { it != targetUid }
      val withoutBlue = room.bluePlayerUids.filter { it != targetUid }
      if (safeTeam == "red" && withoutRed.size >= 3) {
        return Result.failure(IllegalStateException("الفريق الأول مكتمل (3 لاعبين)"))
      }
      if (safeTeam == "blue" && withoutBlue.size >= 3) {
        return Result.failure(IllegalStateException("الفريق الثاني مكتمل (3 لاعبين)"))
      }
      val newRed = if (safeTeam == "red") withoutRed + targetUid else withoutRed
      val newBlue = if (safeTeam == "blue") withoutBlue + targetUid else withoutBlue
      val batch = db.batch()
      batch.update(
        docRef,
        mapOf(
          "redPlayerUids" to newRed,
          "bluePlayerUids" to newBlue,
          "updatedAt" to FieldValue.serverTimestamp(),
        ),
      )
      batch.update(
        docRef.collection("players").document(targetUid),
        mapOf(
          "team" to safeTeam,
          "lastSeenAt" to FieldValue.serverTimestamp(),
        ),
      )
      batch.commit().await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.UPDATE, docRef.path)
      Result.failure(e)
    }
  }

  suspend fun kickPlayer(roomCode: String, targetUid: String): Result<Unit> {
    val code = extractPresenterRoomCode(roomCode)
      ?: return Result.failure(IllegalArgumentException("Invalid roomCode"))
    val docRef = db.collection("presenter_rooms").document(code)
    return try {
      val uid = requireUid()
      val room = docRef.get().await().toObject(PresenterRoom::class.java)
        ?: return Result.failure(IllegalStateException("الغرفة غير موجودة"))
      check(room.hostUid == uid) { "المقدّم فقط يملك صلاحية طرد اللاعبين" }
      if (targetUid == uid) return Result.success(Unit)
      val playerSnap = runCatching { docRef.collection("players").document(targetUid).get().await() }.getOrNull()
      val targetName = playerSnap?.getString("name").orEmpty()
      val nextNames = if (targetName.isNotBlank()) room.playerNames.filter { it != targetName } else room.playerNames
      val batch = db.batch()
      batch.update(
        docRef,
        mapOf(
          "memberUids" to room.memberUids.filter { it != targetUid },
          "redPlayerUids" to room.redPlayerUids.filter { it != targetUid },
          "bluePlayerUids" to room.bluePlayerUids.filter { it != targetUid },
          "playerNames" to nextNames,
          "kickedUids" to (room.kickedUids + targetUid).distinct().takeLast(16),
          "updatedAt" to FieldValue.serverTimestamp(),
        ),
      )
      if (playerSnap != null && playerSnap.exists()) {
        batch.update(
          docRef.collection("players").document(targetUid),
          mapOf(
            "kicked" to true,
            "lastSeenAt" to FieldValue.serverTimestamp(),
          ),
        )
      }
      batch.commit().await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.UPDATE, docRef.path)
      Result.failure(e)
    }
  }

  suspend fun claimFirstBuzz(
    roomCode: String,
    playerName: String,
    team: String,
  ): Result<Boolean> {
    val code = extractPresenterRoomCode(roomCode)
      ?: return Result.failure(IllegalArgumentException("Invalid roomCode"))
    val docRef = db.collection("presenter_rooms").document(code)
    return try {
      val uid = requireUid()
      val safeTeam = if (team == "blue") "blue" else "red"
      val safeName = sanitizePlayerName(playerName).take(20)
      val won = db.runTransaction { tx ->
        val snap = tx.get(docRef)
        if (!snap.exists()) return@runTransaction false
        val status = snap.getString("status") ?: ""
        val qState = snap.getString("questionState") ?: ""
        val existingWinner = snap.getString("firstBuzzUid") ?: ""
        if (status != "playing" || qState != "buzz_open" || existingWinner.isNotEmpty()) {
          return@runTransaction false
        }
        val locked = if (safeTeam == "red") (snap.getBoolean("lockedRed") == true) else (snap.getBoolean("lockedBlue") == true)
        if (locked) return@runTransaction false
        val nowMs = System.currentTimeMillis()
        tx.update(
          docRef,
          mapOf(
            "firstBuzzUid" to uid,
            "firstBuzzName" to safeName,
            "firstBuzzTeam" to safeTeam,
            "firstBuzzAtMs" to nowMs,
            "questionState" to "answering",
            "updatedAt" to FieldValue.serverTimestamp(),
          ),
        )
        true
      }.await()
      Result.success(won)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.UPDATE, docRef.path)
      Result.failure(e)
    }
  }

  suspend fun submitAbsentAnswer(
    roomCode: String,
    buzzToken: String,
    playerName: String,
    team: String,
    answerText: String,
  ): Result<Unit> {
    val code = extractPresenterRoomCode(roomCode)
      ?: return Result.failure(IllegalArgumentException("Invalid roomCode"))
    val safeToken = buzzToken.trim().take(48)
    val cleanAnswer = answerText.trim().take(60)
    if (safeToken.isEmpty()) return Result.failure(IllegalArgumentException("رمز السؤال غير صالح"))
    if (cleanAnswer.isEmpty()) return Result.failure(IllegalArgumentException("اكتب إجابتك أولاً"))
    val subRef = db.collection("presenter_rooms").document(code).collection("submissions").document(safeToken)
    return try {
      val uid = requireUid()
      subRef.set(
        mapOf(
          "uid" to uid,
          "playerName" to sanitizePlayerName(playerName).take(20),
          "team" to (if (team == "blue") "blue" else "red"),
          "buzzToken" to safeToken,
          "answerText" to cleanAnswer,
          "submittedAt" to FieldValue.serverTimestamp(),
        )
      ).await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.CREATE, subRef.path)
      Result.failure(e)
    }
  }

  suspend fun updatePlayerPresence(
    roomCode: String,
    connected: Boolean,
    foulUntilMs: Long? = null,
  ): Result<Unit> {
    val code = extractPresenterRoomCode(roomCode) ?: return Result.success(Unit)
    val uid = auth.currentUser?.uid ?: return Result.success(Unit)
    val playerRef = db.collection("presenter_rooms").document(code).collection("players").document(uid)
    return try {
      val map = mutableMapOf<String, Any>(
        "connected" to connected,
        "lastSeenAt" to FieldValue.serverTimestamp(),
      )
      if (foulUntilMs != null && foulUntilMs >= 0L) {
        map["foulUntilMs"] = foulUntilMs
      }
      playerRef.update(map).await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      Result.failure(e)
    }
  }

  suspend fun updatePlayerReady(roomCode: String, ready: Boolean): Result<Unit> {
    val code = extractPresenterRoomCode(roomCode) ?: return Result.success(Unit)
    val uid = auth.currentUser?.uid ?: return Result.success(Unit)
    val playerRef = db.collection("presenter_rooms").document(code).collection("players").document(uid)
    return try {
      playerRef.update(
        mapOf(
          "ready" to ready,
          "lastSeenAt" to FieldValue.serverTimestamp(),
        )
      ).await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.UPDATE, playerRef.path)
      Result.failure(e)
    }
  }

  suspend fun resetAllPlayersReady(roomCode: String): Result<Unit> {
    val code = extractPresenterRoomCode(roomCode) ?: return Result.success(Unit)
    val colRef = db.collection("presenter_rooms").document(code).collection("players")
    return try {
      requireUid()
      val snap = colRef.get().await()
      if (snap.documents.isEmpty()) return Result.success(Unit)
      val batch = db.batch()
      for (doc in snap.documents) {
        batch.update(
          doc.reference,
          mapOf(
            "ready" to false,
            "lastSeenAt" to FieldValue.serverTimestamp(),
          ),
        )
      }
      batch.commit().await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.UPDATE, colRef.path)
      Result.failure(e)
    }
  }

  suspend fun syncPlayerTeamSetup(
    roomCode: String,
    team: String,
    name: String,
    color: String,
    tone: String,
  ): Result<Unit> {
    val code = extractPresenterRoomCode(roomCode)
      ?: return Result.failure(IllegalArgumentException("Invalid presenter roomCode"))
    val docRef = db.collection("presenter_rooms").document(code)
    return try {
      requireUid()
      val safeTeam = if (team == "blue") "blue" else "red"
      val safeColor = color.takeIf { it in VALID_COLORS } ?: return Result.success(Unit)
      val safeTone = tone.takeIf { it in VALID_TONES } ?: return Result.success(Unit)
      val safeName = name.trim().take(60).ifEmpty {
        if (safeTeam == "blue") "الفريق الثاني" else "الفريق الأول"
      }
      val payload =
        if (safeTeam == "blue") {
          mapOf(
            "blueName" to safeName,
            "blueColor" to safeColor,
            "blueTone" to safeTone,
            "updatedAt" to FieldValue.serverTimestamp(),
          )
        } else {
          mapOf(
            "redName" to safeName,
            "redColor" to safeColor,
            "redTone" to safeTone,
            "updatedAt" to FieldValue.serverTimestamp(),
          )
        }
      docRef.update(payload).await()
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.UPDATE, docRef.path)
      Result.failure(e)
    }
  }

  suspend fun closeOrLeaveRoom(roomCode: String): Result<Unit> {
    val code = extractPresenterRoomCode(roomCode) ?: return Result.success(Unit)
    val docRef = db.collection("presenter_rooms").document(code)
    return try {
      val uid = requireUid()
      val snap = docRef.get().await()
      if (!snap.exists()) return Result.success(Unit)
      val room = snap.toObject(PresenterRoom::class.java) ?: return Result.success(Unit)
      if (room.hostUid == uid) {
        deleteRoomSubcollections(code)
        if (room.status == "lobby" && room.memberUids.size <= 1) {
          docRef.delete().await()
        } else {
          docRef.update(
            mapOf(
              "status" to "closed",
              "expireAt" to Timestamp(Date(System.currentTimeMillis() + CLOSED_ROOM_TTL_MS)),
              "updatedAt" to FieldValue.serverTimestamp(),
            )
          ).await()
        }
        runCatching {
          db.collection("users").document(uid).collection("hosted_presenter_rooms").document(code).delete().await()
        }
      } else if (uid in room.memberUids) {
        updatePlayerPresence(code, connected = false)
      }
      Result.success(Unit)
    } catch (e: CancellationException) {
      throw e
    } catch (e: Exception) {
      handleFirestoreError(e, OperationType.WRITE, docRef.path)
      Result.failure(e)
    }
  }
}
