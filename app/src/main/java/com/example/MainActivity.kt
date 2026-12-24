package com.example

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.credentials.CredentialManager
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.example.ai.AnswerJudgeViewModel
import com.example.ai.JudgeUiState
import com.example.ai.configureAppCheck
import com.example.auth.AuthGateway
import com.example.data.FeedbackAndErrorRepository
import com.example.data.GoogleAuthHelper
import com.example.data.MatchRecord
import com.example.data.OnlineRoom
import com.example.data.OnlineRoomRepository
import com.example.data.PresenterHostState
import com.example.data.PresenterPlayer
import com.example.data.PresenterRoom
import com.example.data.PresenterRoomRepository
import com.example.data.PresenterSubmission
import com.example.data.QuestionReportRepository
import com.example.data.UserProfile
import com.example.data.UserProfileRepository
import com.example.data.authStateFlow
import com.example.ui.theme.MyApplicationTheme
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.auth
import com.google.firebase.firestore.FirebaseFirestoreException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

class MainActivity : ComponentActivity() {

  private var pendingExportJson: String? = null
  private var incomingRoomInvite by mutableStateOf<String?>(null)
  private var incomingPresenterInvite by mutableStateOf<String?>(null)
  private var lastFullscreen: Boolean = false
  private var lastInGameScreen: Boolean = false

  private val createJsonLauncher =
    registerForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri: Uri? ->
      val payload = pendingExportJson
      pendingExportJson = null
      if (uri != null && payload != null) {
        runCatching {
          contentResolver.openOutputStream(uri)?.use { stream ->
            stream.write(payload.toByteArray(Charsets.UTF_8))
          }
        }
      }
    }

  private fun parseRoomInviteFromIntent(intent: Intent?) {
    val dataStr = intent?.dataString ?: return
    val presenterExtracted = PresenterRoomRepository.extractPresenterRoomCode(dataStr)
    if (presenterExtracted != null && (dataStr.contains("p_room=") || dataStr.contains("presenter/"))) {
      incomingPresenterInvite = presenterExtracted
      return
    }
    val extracted = OnlineRoomRepository.extractRoomCode(dataStr)
    if (extracted != null) {
      incomingRoomInvite = extracted
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    configureAppCheck(this, intent)
    applySystemBarTheme(isDark = false)
    parseRoomInviteFromIntent(intent)

    setContent {
      var isDarkTheme by remember { mutableStateOf(false) }
      MyApplicationTheme(darkTheme = isDarkTheme, dynamicColor = false) {
        LetterHiveScreen(
          isDarkTheme = isDarkTheme,
          pendingRoomInvite = incomingRoomInvite,
          onConsumeRoomInvite = { incomingRoomInvite = null },
          pendingPresenterInvite = incomingPresenterInvite,
          onConsumePresenterInvite = { incomingPresenterInvite = null },
          onThemeChanged = { dark ->
            isDarkTheme = dark
            applySystemBarTheme(dark)
          },
          onToggleImmersive = { enabled -> setImmersiveMode(enabled) },
          onSetInGameScreen = { active -> setInGameScreenMode(active) },
          onSetScreenOrientation = { mode -> setScreenOrientation(mode) },
          onExportJson = { filename, jsonContent ->
            val safeName =
              filename
                .replace(Regex("[^a-zA-Z0-9._-]"), "_")
                .take(64)
                .ifBlank { "letterhive_export.json" }
            pendingExportJson = jsonContent
            createJsonLauncher.launch(safeName)
          },
          onShareInvite = { roomCode, shareLink ->
            val shareText = "تعال نلعب خلية الحروف!\nرمز الغرفة: $roomCode\nرابط الانضمام: $shareLink"
            val sendIntent =
              Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_SUBJECT, "دعوة لمباراة خلية الحروف ($roomCode)")
                putExtra(Intent.EXTRA_TEXT, shareText)
              }
            startActivity(Intent.createChooser(sendIntent, "مشاركة دعوة الغرفة"))
          },
          onShareText = { title, text ->
            val sendIntent =
              Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                if (title.isNotBlank()) putExtra(Intent.EXTRA_SUBJECT, title)
                putExtra(Intent.EXTRA_TEXT, text)
              }
            startActivity(Intent.createChooser(sendIntent, title.ifBlank { "مشاركة النتيجة" }))
          },
          onCopyToClipboard = { text ->
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
            cm?.setPrimaryClip(ClipData.newPlainText("LetterHiveRoom", text))
          },
          onExitApp = { finish() },
        )
      }
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    parseRoomInviteFromIntent(intent)
  }

  private fun applySystemBarTheme(isDark: Boolean) {
    runOnUiThread {
      if (isDark) {
        enableEdgeToEdge(
          statusBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
          navigationBarStyle = SystemBarStyle.dark(android.graphics.Color.TRANSPARENT),
        )
      } else {
        enableEdgeToEdge(
          statusBarStyle = SystemBarStyle.light(
            android.graphics.Color.TRANSPARENT,
            android.graphics.Color.TRANSPARENT,
          ),
          navigationBarStyle = SystemBarStyle.light(
            android.graphics.Color.TRANSPARENT,
            android.graphics.Color.TRANSPARENT,
          ),
        )
      }
      @Suppress("DEPRECATION")
      window.navigationBarColor = android.graphics.Color.TRANSPARENT
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        window.navigationBarDividerColor = android.graphics.Color.TRANSPARENT
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        window.isNavigationBarContrastEnforced = false
        window.isStatusBarContrastEnforced = false
      }
      syncSystemBars(lastFullscreen, lastInGameScreen)
    }
  }

  private fun syncSystemBars(fullscreen: Boolean, inGameScreen: Boolean) {
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.systemBarsBehavior =
      WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    when {
      fullscreen -> controller.hide(WindowInsetsCompat.Type.systemBars())
      inGameScreen -> {
        controller.show(WindowInsetsCompat.Type.statusBars())
        controller.hide(WindowInsetsCompat.Type.navigationBars())
      }
      else -> controller.show(WindowInsetsCompat.Type.systemBars())
    }
  }

  private fun setImmersiveMode(enabled: Boolean) {
    lastFullscreen = enabled
    runOnUiThread {
      syncSystemBars(lastFullscreen, lastInGameScreen)
    }
  }

  private fun setInGameScreenMode(active: Boolean) {
    lastInGameScreen = active
    runOnUiThread {
      syncSystemBars(lastFullscreen, lastInGameScreen)
    }
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) {
      syncSystemBars(lastFullscreen, lastInGameScreen)
    }
  }

  private fun setScreenOrientation(mode: String) {
    runOnUiThread {
      requestedOrientation = when (mode.lowercase()) {
        "landscape" -> ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        "portrait" -> ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        else -> ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
      }
    }
  }
}

private fun buildAuthStateJson(
  user: FirebaseUser?,
  profile: UserProfile?,
  matchHistory: List<MatchRecord>,
  isLoading: Boolean,
  error: String?,
): String {
  val name =
    profile?.displayName?.takeIf { it.isNotBlank() }
      ?: user?.displayName?.takeIf { it.isNotBlank() }
      ?: user?.email?.substringBefore("@")?.takeIf { it.isNotBlank() }
      ?: ""
  val totalDuration = matchHistory.sumOf { it.durationSeconds }
  val avgDuration = if (matchHistory.isNotEmpty()) totalDuration / matchHistory.size else 0L
  val redWins = matchHistory.count { it.winnerTeam == "red" }
  val blueWins = matchHistory.count { it.winnerTeam == "blue" }
  val matchesArray = JSONArray()
  matchHistory.forEach { m ->
    matchesArray.put(
      JSONObject().apply {
        put("id", m.id)
        put("winnerTeam", m.winnerTeam)
        put("winnerName", m.winnerName)
        put("redName", m.redName)
        put("blueName", m.blueName)
        put("boardSize", m.boardSize)
        put("durationSeconds", m.durationSeconds)
        put("redCorrect", m.redCorrect)
        put("blueCorrect", m.blueCorrect)
        put("createdAtMs", m.createdAt?.toDate()?.time ?: 0L)
      }
    )
  }
  return JSONObject()
    .apply {
      put("signedIn", user != null)
      put("uid", user?.uid ?: "")
      put("displayName", name)
      put("email", profile?.email ?: user?.email ?: "")
      put("matchesPlayed", profile?.matchesPlayed ?: 0L)
      put("winsCount", matchHistory.size)
      put("redWins", redWins)
      put("blueWins", blueWins)
      put("totalDurationSeconds", totalDuration)
      put("avgDurationSeconds", avgDuration)
      put("matches", matchesArray)
      put("isLoading", isLoading)
      put("error", error ?: "")
    }
    .toString()
}

private fun buildRoomStateJson(
  user: FirebaseUser?,
  room: OnlineRoom?,
  activeRoomCode: String?,
  isLoading: Boolean,
  error: String?,
): String {
  val code = room?.roomCode?.takeIf { it.isNotBlank() } ?: activeRoomCode ?: ""
  val uid = user?.uid ?: ""
  val mySlot =
    when {
      room == null || uid.isBlank() -> ""
      room.hostUid == uid -> "red"
      room.guestUid == uid -> "blue"
      else -> ""
    }
  val shareLink =
    if (code.isNotBlank()) {
      "https://ais-pre-tppf6vs7wj6lbzsmexruka-68197029196.europe-west2.run.app/?room=$code"
    } else ""
  val deepLink = if (code.isNotBlank()) "letterhive://room/$code" else ""

  return JSONObject()
    .apply {
      put("active", room != null && room.status != "finished")
      put("roomCode", code)
      put("shareLink", shareLink)
      put("deepLink", deepLink)
      put("mySlot", mySlot)
      put("isHost", room != null && uid.isNotBlank() && room.hostUid == uid)
      put("hostUid", room?.hostUid ?: "")
      put("hostName", room?.hostName ?: "")
      put("guestUid", room?.guestUid ?: "")
      put("guestName", room?.guestName ?: "")
      put("status", room?.status ?: "")
      put("hostReady", room?.hostReady ?: false)
      put("guestReady", room?.guestReady ?: false)
      put("redName", room?.redName ?: "")
      put("blueName", room?.blueName ?: "")
      put("redColor", room?.redColor ?: "purple")
      put("blueColor", room?.blueColor ?: "lilac")
      put("redTone", room?.redTone ?: "classic_low")
      put("blueTone", room?.blueTone ?: "crystal_bell")
      put("boardSize", room?.boardSize ?: 5)
      put("difficultyMode", room?.difficultyMode ?: "progressive")
      put("totalRounds", room?.totalRounds ?: 1)
      put("currentRound", room?.currentRound ?: 1)
      put("redRoundWins", room?.redRoundWins ?: 0)
      put("blueRoundWins", room?.blueRoundWins ?: 0)
      put("gamePhase", room?.gamePhase ?: "pick_cell")
      put("turn", room?.turn ?: "red")
      put("boardLetters", JSONArray(room?.boardLetters ?: emptyList<String>()))
      put("boardOwners", JSONArray(room?.boardOwners ?: emptyList<String>()))
      put("selectedR", room?.selectedR ?: -1)
      put("selectedC", room?.selectedC ?: -1)
      put("questionId", room?.questionId ?: "")
      put("questionLetter", room?.questionLetter ?: "")
      put("questionType", room?.questionType ?: "")
      put("questionText", room?.questionText ?: "")
      put("questionAnswer", room?.questionAnswer ?: "")
      put("buzzWinner", room?.buzzWinner ?: "")
      put("buzzOpenedAtMs", room?.buzzOpenedAtMs ?: 0L)
      put("lockedRed", room?.lockedRed ?: false)
      put("lockedBlue", room?.lockedBlue ?: false)
      put("redSkips", room?.redSkips ?: 2)
      put("blueSkips", room?.blueSkips ?: 2)
      put("redCorrect", room?.redCorrect ?: 0)
      put("blueCorrect", room?.blueCorrect ?: 0)
      put("answerRevealed", room?.answerRevealed ?: false)
      put("winnerTeam", room?.winnerTeam ?: "")
      put("winningPath", JSONArray(room?.winningPath ?: emptyList<String>()))
      put("matchStartedAtMs", room?.matchStartedAtMs ?: 0L)
      put("questionStartedAtMs", room?.questionStartedAtMs ?: 0L)
      put("skipRequestStatus", room?.skipRequestStatus ?: "")
      put("skipRequestBy", room?.skipRequestBy ?: "")
      put("quickMsgId", room?.quickMsgId ?: "")
      put("quickMsgKey", room?.quickMsgKey ?: "")
      put("quickMsgSender", room?.quickMsgSender ?: "")
      put("quickMsgText", room?.quickMsgText ?: "")
      put("submittedAnswer", room?.submittedAnswer ?: "")
      put("revengeRequestStatus", room?.revengeRequestStatus ?: "")
      put("revengeRequestBy", room?.revengeRequestBy ?: "")
      put("revengeRequestFromName", room?.revengeRequestFromName ?: "")
      put("revengeStarterTurn", room?.revengeStarterTurn ?: "")
      put("isLoading", isLoading)
      put("error", error ?: "")
    }
    .toString()
}

private fun buildPresenterStateJson(
  user: FirebaseUser?,
  room: PresenterRoom?,
  players: List<PresenterPlayer>,
  hostState: PresenterHostState?,
  submissions: List<PresenterSubmission>,
  activeCode: String?,
  isLoading: Boolean,
  error: String?,
): String {
  val code = room?.roomCode?.takeIf { it.isNotBlank() } ?: activeCode ?: ""
  val uid = user?.uid ?: ""
  val isHost = room != null && uid.isNotBlank() && room.hostUid == uid
  val myPlayer = players.firstOrNull { it.uid == uid }
  val myTeam = when {
    room == null || uid.isBlank() -> ""
    uid in room.redPlayerUids -> "red"
    uid in room.bluePlayerUids -> "blue"
    else -> myPlayer?.team ?: ""
  }
  val shareLink =
    if (code.isNotBlank()) {
      "https://ais-pre-tppf6vs7wj6lbzsmexruka-68197029196.europe-west2.run.app/?p_room=$code"
    } else ""
  val deepLink = if (code.isNotBlank()) "letterhive://presenter/$code" else ""

  val playersJson = JSONArray()
  players.sortedBy { it.joinedAt?.toDate()?.time ?: 0L }.forEach { p ->
    playersJson.put(
      JSONObject().apply {
        put("uid", p.uid)
        put("name", p.name)
        put("team", p.team)
        put("connected", p.connected)
        put("foulUntilMs", p.foulUntilMs)
        put("kicked", p.kicked)
        put("ready", p.ready)
        put("lastSeenAtMs", p.lastSeenAt?.toDate()?.time ?: 0L)
      }
    )
  }

  val hostPrivateJson = if (isHost && hostState != null) {
    JSONObject().apply {
      put("questionId", hostState.questionId)
      put("questionLetter", hostState.questionLetter)
      put("questionType", hostState.questionType)
      put("questionText", hostState.questionText)
      put("questionAnswer", hostState.questionAnswer)
      put("questionAlts", JSONArray(hostState.questionAlts))
    }
  } else {
    JSONObject.NULL
  }

  val curToken = room?.buzzToken.orEmpty()
  val activeSub = if (isHost && curToken.isNotBlank()) {
    submissions.firstOrNull { it.buzzToken == curToken }
  } else null
  val submissionJson = if (activeSub != null) {
    JSONObject().apply {
      put("uid", activeSub.uid)
      put("playerName", activeSub.playerName)
      put("team", activeSub.team)
      put("buzzToken", activeSub.buzzToken)
      put("answerText", activeSub.answerText)
      put("submittedAtMs", activeSub.submittedAt?.toDate()?.time ?: 0L)
    }
  } else {
    JSONObject.NULL
  }

  return JSONObject()
    .apply {
      put("active", room != null && room.status != "closed")
      put("roomCode", code)
      put("shareLink", shareLink)
      put("deepLink", deepLink)
      put("myUid", uid)
      put("isHost", isHost)
      put("myTeam", myTeam)
      put("myName", myPlayer?.name ?: "")
      put("myReady", myPlayer?.ready ?: false)
      put("myFoulUntilMs", myPlayer?.foulUntilMs ?: 0L)
      put("kicked", (uid.isNotBlank() && room != null && uid in room.kickedUids) || (myPlayer?.kicked == true))
      put("hostUid", room?.hostUid ?: "")
      put("hostName", room?.hostName ?: "")
      put("hostReady", room?.hostReady ?: false)
      put("status", room?.status ?: "")
      put("presenceMode", room?.presenceMode ?: "present")
      put("foulPenaltyEnabled", room?.foulPenaltyEnabled ?: true)
      put("autoOpenBuzzer", room?.autoOpenBuzzer ?: true)
      put("allowMidGameJoin", room?.allowMidGameJoin ?: false)
      put("redName", room?.redName ?: "الفريق الأول")
      put("blueName", room?.blueName ?: "الفريق الثاني")
      put("redColor", room?.redColor ?: "purple")
      put("blueColor", room?.blueColor ?: "lilac")
      put("redTone", room?.redTone ?: "classic_low")
      put("blueTone", room?.blueTone ?: "crystal_bell")
      put("boardSize", room?.boardSize ?: 5)
      put("difficultyMode", room?.difficultyMode ?: "progressive")
      put("totalRounds", room?.totalRounds ?: 1)
      put("currentRound", room?.currentRound ?: 1)
      put("redRoundWins", room?.redRoundWins ?: 0)
      put("blueRoundWins", room?.blueRoundWins ?: 0)
      put("turn", room?.turn ?: "red")
      put("boardLetters", JSONArray(room?.boardLetters ?: emptyList<String>()))
      put("boardOwners", JSONArray(room?.boardOwners ?: emptyList<String>()))
      put("selectedR", room?.selectedR ?: -1)
      put("selectedC", room?.selectedC ?: -1)
      put("questionState", room?.questionState ?: "pick_cell")
      put("buzzToken", room?.buzzToken ?: "")
      put("questionLetter", room?.questionLetter ?: "")
      put("questionType", room?.questionType ?: "")
      put("publicQuestionText", room?.publicQuestionText ?: "")
      put("revealedAnswer", room?.revealedAnswer ?: "")
      put("revealedSubmittedAnswer", room?.revealedSubmittedAnswer ?: "")
      put("revealedSubmittedName", room?.revealedSubmittedName ?: "")
      put("firstBuzzUid", room?.firstBuzzUid ?: "")
      put("firstBuzzName", room?.firstBuzzName ?: "")
      put("firstBuzzTeam", room?.firstBuzzTeam ?: "")
      put("firstBuzzAtMs", room?.firstBuzzAtMs ?: 0L)
      put("buzzOpenedAtMs", room?.buzzOpenedAtMs ?: 0L)
      put("answerDeadlineMs", room?.answerDeadlineMs ?: 0L)
      put("lockedRed", room?.lockedRed ?: false)
      put("lockedBlue", room?.lockedBlue ?: false)
      put("redCorrect", room?.redCorrect ?: 0)
      put("blueCorrect", room?.blueCorrect ?: 0)
      put("winnerTeam", room?.winnerTeam ?: "")
      put("winningPath", JSONArray(room?.winningPath ?: emptyList<String>()))
      put("matchStartedAtMs", room?.matchStartedAtMs ?: 0L)
      put("players", playersJson)
      put("hostPrivate", hostPrivateJson)
      put("latestSubmission", submissionJson)
      put("isLoading", isLoading)
      put("error", error ?: "")
    }
    .toString()
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
fun LetterHiveScreen(
  isDarkTheme: Boolean,
  pendingRoomInvite: String?,
  onConsumeRoomInvite: () -> Unit,
  pendingPresenterInvite: String?,
  onConsumePresenterInvite: () -> Unit,
  onThemeChanged: (Boolean) -> Unit,
  onToggleImmersive: (Boolean) -> Unit,
  onSetInGameScreen: (Boolean) -> Unit,
  onSetScreenOrientation: (String) -> Unit,
  onExportJson: (String, String) -> Unit,
  onShareInvite: (String, String) -> Unit,
  onShareText: (String, String) -> Unit,
  onCopyToClipboard: (String) -> Unit,
  onExitApp: () -> Unit,
) {
  val context = LocalContext.current
  val coroutineScope = rememberCoroutineScope()
  val credentialManager = remember(context) { CredentialManager.create(context) }
  val userProfileRepository = remember(context) { UserProfileRepository(context.applicationContext) }
  val onlineRoomRepository = remember(context) { OnlineRoomRepository(context.applicationContext) }
  val presenterRoomRepository = remember(context) { PresenterRoomRepository(context.applicationContext) }
  val questionReportRepository = remember(context) { QuestionReportRepository(context.applicationContext) }
  val feedbackAndErrorRepository = remember(context) { FeedbackAndErrorRepository(context.applicationContext) }
  val answerJudgeViewModel: AnswerJudgeViewModel = viewModel()
  val judgeUiState by answerJudgeViewModel.uiState.collectAsStateWithLifecycle()
  var lastDispatchedJudgeRequestId by remember { mutableStateOf<String?>(null) }

  val currentUser by Firebase.auth.authStateFlow().collectAsStateWithLifecycle(
    initialValue = Firebase.auth.currentUser
  )
  var userProfile by remember { mutableStateOf<UserProfile?>(null) }
  var matchHistory by remember { mutableStateOf<List<MatchRecord>>(emptyList()) }
  var isAuthLoading by remember { mutableStateOf(false) }
  var authError by remember { mutableStateOf<String?>(null) }

  var activeRoomCode by remember { mutableStateOf<String?>(null) }
  var onlineRoom by remember { mutableStateOf<OnlineRoom?>(null) }
  var isRoomLoading by remember { mutableStateOf(false) }
  var roomError by remember { mutableStateOf<String?>(null) }

  var activePresenterCode by remember { mutableStateOf<String?>(null) }
  var presenterRoom by remember { mutableStateOf<PresenterRoom?>(null) }
  var presenterPlayers by remember { mutableStateOf<List<PresenterPlayer>>(emptyList()) }
  var presenterHostState by remember { mutableStateOf<PresenterHostState?>(null) }
  var presenterSubmissions by remember { mutableStateOf<List<PresenterSubmission>>(emptyList()) }
  var isPresenterLoading by remember { mutableStateOf(false) }
  var presenterError by remember { mutableStateOf<String?>(null) }

  var isImmersive by remember { mutableStateOf(false) }
  var webViewRef by remember { mutableStateOf<WebView?>(null) }
  var filePathCallback by remember { mutableStateOf<ValueCallback<Array<Uri>>?>(null) }

  LaunchedEffect(judgeUiState, webViewRef) {
    val wv = webViewRef ?: return@LaunchedEffect
    when (val state = judgeUiState) {
      is JudgeUiState.Success -> {
        if (lastDispatchedJudgeRequestId != state.requestId) {
          lastDispatchedJudgeRequestId = state.requestId
          val payload =
            JSONObject()
              .apply {
                put("requestId", state.requestId)
                put("ok", true)
                put("isCorrect", state.isCorrect)
                put("reason", state.reason)
                put("error", "")
              }
              .toString()
          wv.evaluateJavascript("window.onAndroidAiJudgeResult && window.onAndroidAiJudgeResult($payload)", null)
          answerJudgeViewModel.clearResult()
        }
      }
      is JudgeUiState.Error -> {
        if (lastDispatchedJudgeRequestId != state.requestId) {
          lastDispatchedJudgeRequestId = state.requestId
          val payload =
            JSONObject()
              .apply {
                put("requestId", state.requestId)
                put("ok", false)
                put("isCorrect", false)
                put("reason", "")
                put("error", state.message)
              }
              .toString()
          wv.evaluateJavascript("window.onAndroidAiJudgeResult && window.onAndroidAiJudgeResult($payload)", null)
          answerJudgeViewModel.clearResult()
        }
      }
      JudgeUiState.Idle, is JudgeUiState.Judging -> Unit
    }
  }

  LaunchedEffect(Unit) {
    val prefs =
      context.applicationContext.getSharedPreferences("letterhive_prefs", Context.MODE_PRIVATE)
    if (prefs.getBoolean("seen_how_to_play", false)) {
      GoogleAuthHelper.attemptAutoSignIn(
        context = context,
        credentialManager = credentialManager,
        onAuthSuccess = { authError = null },
        onUnauthenticated = {},
        scope = coroutineScope,
      )
    }
  }

  LaunchedEffect(currentUser?.uid) {
    val user = currentUser
    if (user != null) {
      authError = null
      userProfileRepository.upsertSignedInProfile(user)
    } else {
      userProfile = null
      matchHistory = emptyList()
      activeRoomCode = null
      onlineRoom = null
      roomError = null
      activePresenterCode = null
      presenterRoom = null
      presenterPlayers = emptyList()
      presenterHostState = null
      presenterSubmissions = emptyList()
      presenterError = null
    }
  }

  key(currentUser?.uid) {
    val uid = currentUser?.uid
    if (uid != null) {
      LaunchedEffect(uid) {
        userProfileRepository
          .observeProfile(uid)
          .catch { error ->
            val isFirestoreError =
              generateSequence(error) { it.cause }.any { it is FirebaseFirestoreException }
            if (!isFirestoreError && error is CancellationException) throw error
            authError = error.localizedMessage ?: "تعذّر تحميل بيانات الحساب"
          }
          .collect { profile ->
            userProfile = profile
          }
      }
      LaunchedEffect("history_$uid") {
        userProfileRepository
          .observeMatchHistory(uid)
          .catch { error ->
            val isFirestoreError =
              generateSequence(error) { it.cause }.any { it is FirebaseFirestoreException }
            if (!isFirestoreError && error is CancellationException) throw error
            authError = error.localizedMessage ?: "تعذّر تحميل سجل المباريات"
          }
          .collect { list ->
            matchHistory = list
          }
      }
    }
  }

  key(currentUser?.uid, activeRoomCode) {
    val uid = currentUser?.uid
    val code = activeRoomCode
    if (uid != null && !code.isNullOrBlank()) {
      LaunchedEffect("room_${uid}_$code") {
        onlineRoomRepository
          .observeRoom(code)
          .catch { error ->
            val isFirestoreError =
              generateSequence(error) { it.cause }.any { it is FirebaseFirestoreException }
            if (!isFirestoreError && error is CancellationException) throw error
            roomError = error.localizedMessage ?: "تعذّر الاتصال بالغرفة"
          }
          .collect { room ->
            onlineRoom = room
            if (room == null || room.status == "finished") {
              activeRoomCode = null
            }
          }
      }
    }
  }

  key(currentUser?.uid, activePresenterCode) {
    val uid = currentUser?.uid
    val pCode = activePresenterCode
    if (uid != null && !pCode.isNullOrBlank()) {
      LaunchedEffect("p_room_${uid}_$pCode") {
        presenterRoomRepository
          .observeRoom(pCode)
          .catch { error ->
            val isFirestoreError =
              generateSequence(error) { it.cause }.any { it is FirebaseFirestoreException }
            if (!isFirestoreError && error is CancellationException) throw error
            presenterError = "هذه الغرفة لم تعد متاحة"
          }
          .collect { room ->
            val hadRoom = presenterRoom != null
            presenterRoom = room
            if (room == null && hadRoom) {
              activePresenterCode = null
            }
          }
      }
      LaunchedEffect("p_players_${uid}_$pCode") {
        presenterRoomRepository
          .observePlayers(pCode)
          .catch { error ->
            val isFirestoreError =
              generateSequence(error) { it.cause }.any { it is FirebaseFirestoreException }
            if (!isFirestoreError && error is CancellationException) throw error
            android.util.Log.w("PresenterRoom", "observePlayers error: ${error.message}", error)
          }
          .collect { list ->
            presenterPlayers = list
          }
      }
    }
  }

  key(currentUser?.uid, activePresenterCode, presenterRoom?.hostUid) {
    val uid = currentUser?.uid
    val pCode = activePresenterCode
    if (uid != null && !pCode.isNullOrBlank() && presenterRoom?.hostUid == uid) {
      LaunchedEffect("p_host_${uid}_$pCode") {
        presenterRoomRepository
          .observeHostState(pCode)
          .catch { _ -> }
          .collect { st ->
            presenterHostState = st
          }
      }
      LaunchedEffect("p_subs_${uid}_$pCode") {
        presenterRoomRepository
          .observeSubmissions(pCode)
          .catch { _ -> }
          .collect { list ->
            presenterSubmissions = list
          }
      }
    } else {
      presenterHostState = null
      presenterSubmissions = emptyList()
    }
  }

  val authStateJson = remember(currentUser, userProfile, matchHistory, isAuthLoading, authError) {
    buildAuthStateJson(currentUser, userProfile, matchHistory, isAuthLoading, authError)
  }
  val latestAuthStateJson by rememberUpdatedState(authStateJson)

  val roomStateJson = remember(currentUser, onlineRoom, activeRoomCode, isRoomLoading, roomError) {
    buildRoomStateJson(currentUser, onlineRoom, activeRoomCode, isRoomLoading, roomError)
  }
  val latestRoomStateJson by rememberUpdatedState(roomStateJson)
  val presenterStateJson = remember(
    currentUser,
    presenterRoom,
    presenterPlayers,
    presenterHostState,
    presenterSubmissions,
    activePresenterCode,
    isPresenterLoading,
    presenterError,
  ) {
    buildPresenterStateJson(
      user = currentUser,
      room = presenterRoom,
      players = presenterPlayers,
      hostState = presenterHostState,
      submissions = presenterSubmissions,
      activeCode = activePresenterCode,
      isLoading = isPresenterLoading,
      error = presenterError,
    )
  }
  val latestPresenterStateJson by rememberUpdatedState(presenterStateJson)
  val latestPendingInvite by rememberUpdatedState(pendingRoomInvite)
  val latestPendingPresenterInvite by rememberUpdatedState(pendingPresenterInvite)

  LaunchedEffect(authStateJson, webViewRef) {
    webViewRef?.evaluateJavascript(
      "window.onAndroidAuthState && window.onAndroidAuthState($authStateJson)",
      null,
    )
  }

  LaunchedEffect(roomStateJson, webViewRef) {
    webViewRef?.evaluateJavascript(
      "window.onAndroidRoomState && window.onAndroidRoomState($roomStateJson)",
      null,
    )
  }

  LaunchedEffect(presenterStateJson, webViewRef) {
    webViewRef?.evaluateJavascript(
      "window.onAndroidPresenterState && window.onAndroidPresenterState($presenterStateJson)",
      null,
    )
  }

  LaunchedEffect(pendingRoomInvite, webViewRef) {
    val invite = pendingRoomInvite
    if (!invite.isNullOrBlank() && webViewRef != null) {
      val quoted = JSONObject.quote(invite)
      webViewRef?.evaluateJavascript(
        "window.onAndroidRoomInvite && window.onAndroidRoomInvite($quoted)",
        null,
      )
    }
  }

  LaunchedEffect(pendingPresenterInvite, webViewRef) {
    val invite = pendingPresenterInvite
    if (!invite.isNullOrBlank() && webViewRef != null) {
      val quoted = JSONObject.quote(invite)
      webViewRef?.evaluateJavascript(
        "window.onAndroidPresenterInvite && window.onAndroidPresenterInvite($quoted)",
        null,
      )
    }
  }

  val openJsonLauncher =
    rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri: Uri? ->
      val callback = filePathCallback
      filePathCallback = null
      if (callback != null) {
        if (uri != null) {
          callback.onReceiveValue(arrayOf(uri))
        } else {
          callback.onReceiveValue(null)
        }
      } else if (uri != null) {
        coroutineScope.launch(Dispatchers.Main) {
          val rawText =
            withContext(Dispatchers.IO) {
              runCatching {
                context.contentResolver.openInputStream(uri)?.use { stream ->
                  val bytes = ByteArray(2 * 1024 * 1024)
                  val out = java.io.ByteArrayOutputStream()
                  var total = 0
                  while (total < bytes.size) {
                    val read = stream.read(bytes, 0, minOf(8192, bytes.size - total))
                    if (read <= 0) break
                    out.write(bytes, 0, read)
                    total += read
                  }
                  out.toString(Charsets.UTF_8.name())
                }
              }.getOrNull()
            }
          val quoted = JSONObject.quote(rawText ?: "")
          webViewRef?.evaluateJavascript(
            "window.onAndroidCustomQuestionsFilePicked && window.onAndroidCustomQuestionsFilePicked($quoted)",
            null,
          )
        }
      }
    }

  BackHandler {
    val wv = webViewRef
    if (wv != null) {
      wv.evaluateJavascript("(window.handleAndroidBack ? window.handleAndroidBack() : 'exit')") { result ->
        if (result == "\"exit\"" || result == "null") {
          onExitApp()
        }
      }
    } else {
      onExitApp()
    }
  }

  val containerBgColor = if (isDarkTheme) Color(0xFF14192B) else Color(0xFFFBF6EC)
  val webViewBgInt = android.graphics.Color.parseColor(if (isDarkTheme) "#14192B" else "#FBF6EC")

  val containerModifier =
    if (isImmersive) {
      Modifier.fillMaxSize().background(containerBgColor)
    } else {
      Modifier.fillMaxSize().background(containerBgColor).windowInsetsPadding(WindowInsets.safeDrawing)
    }

  Box(modifier = containerModifier) {
    AndroidView(
      modifier = Modifier.fillMaxSize(),
      factory = { ctx ->
        WebView(ctx).apply {
          layoutParams =
            ViewGroup.LayoutParams(
              ViewGroup.LayoutParams.MATCH_PARENT,
              ViewGroup.LayoutParams.MATCH_PARENT,
            )
          setBackgroundColor(webViewBgInt)
          overScrollMode = WebView.OVER_SCROLL_NEVER
          isVerticalScrollBarEnabled = false
          isHorizontalScrollBarEnabled = false

          settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = false
            allowFileAccess = false
            allowContentAccess = false
            @Suppress("DEPRECATION")
            allowFileAccessFromFileURLs = false
            @Suppress("DEPRECATION")
            allowUniversalAccessFromFileURLs = false
            mediaPlaybackRequiresUserGesture = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            useWideViewPort = true
            loadWithOverviewMode = true
            cacheMode = WebSettings.LOAD_NO_CACHE
          }

          addJavascriptInterface(
            AndroidHiveBridge(
              context = ctx,
              onSetFullscreen = { enabled ->
                isImmersive = enabled
                onToggleImmersive(enabled)
              },
              onSetInGameScreen = onSetInGameScreen,
              onSetScreenOrientation = onSetScreenOrientation,
              onSetTheme = { theme ->
                onThemeChanged(theme != "light")
              },
              onExportJson = onExportJson,
              onRequestGoogleSignIn = {
                coroutineScope.launch(Dispatchers.Main) {
                  isAuthLoading = true
                  authError = null
                  GoogleAuthHelper.onGoogleSignInClicked(
                    context = ctx,
                    credentialManager = credentialManager,
                    onAuthSuccess = {
                      isAuthLoading = false
                      authError = null
                    },
                    onAuthError = { msg ->
                      isAuthLoading = false
                      authError = msg
                    },
                    onAuthCancelled = {
                      isAuthLoading = false
                    },
                    scope = coroutineScope,
                  )
                }
              },
              onRequestSignOut = {
                coroutineScope.launch(Dispatchers.Main) {
                  isAuthLoading = true
                  authError = null
                  GoogleAuthHelper.signOut(
                    credentialManager = credentialManager,
                    scope = coroutineScope,
                    onSignOutComplete = {
                      isAuthLoading = false
                    },
                  )
                }
              },
              onRequestDeleteAccount = {
                coroutineScope.launch(Dispatchers.Main) {
                  isAuthLoading = true
                  authError = null
                  val res =
                    GoogleAuthHelper.deleteSignedInAccount(
                      context = ctx,
                      credentialManager = credentialManager,
                      activeRoomCode = activeRoomCode,
                      userProfileRepository = userProfileRepository,
                      onlineRoomRepository = onlineRoomRepository,
                    )
                  isAuthLoading = false
                  res.onSuccess {
                    activeRoomCode = null
                    onlineRoom = null
                    roomError = null
                    userProfile = null
                    matchHistory = emptyList()
                    webViewRef?.evaluateJavascript(
                      "window.onAndroidAccountDeleted && window.onAndroidAccountDeleted()",
                      null,
                    )
                  }
                  res.onFailure { err ->
                    authError = err.localizedMessage ?: "تعذّر حذف الحساب حالياً، حاول مجدداً"
                  }
                }
              },
              onGetAuthStateJson = { latestAuthStateJson },
              onRecordMatchStarted = {
                val uid = Firebase.auth.currentUser?.uid
                if (uid != null) {
                  coroutineScope.launch {
                    userProfileRepository.incrementMatchesPlayed(uid)
                  }
                }
              },
              onRecordMatchResult = { winnerTeam, winnerName, redName, blueName, boardSize, durationSeconds, redCorrect, blueCorrect ->
                val uid = Firebase.auth.currentUser?.uid
                if (uid != null) {
                  coroutineScope.launch {
                    userProfileRepository.addMatchRecord(
                      userId = uid,
                      winnerTeam = winnerTeam,
                      winnerName = winnerName,
                      redName = redName,
                      blueName = blueName,
                      boardSize = boardSize,
                      durationSeconds = durationSeconds,
                      redCorrect = redCorrect,
                      blueCorrect = blueCorrect,
                    )
                  }
                }
              },
              onDeleteMatchRecord = { matchId ->
                val uid = Firebase.auth.currentUser?.uid
                if (uid != null) {
                  coroutineScope.launch {
                    userProfileRepository.deleteMatchRecord(uid, matchId)
                  }
                }
              },
              onCreateOnlineRoom = { redColor, blueColor, redTone, blueTone, boardSize, totalRounds, difficultyMode, playerName ->
                val user = Firebase.auth.currentUser
                if (user != null) {
                  coroutineScope.launch(Dispatchers.Main) {
                    isRoomLoading = true
                    roomError = null
                    val res =
                      onlineRoomRepository.createRoom(
                        user = user,
                        redColor = redColor,
                        blueColor = blueColor,
                        redTone = redTone,
                        blueTone = blueTone,
                        boardSize = boardSize,
                        totalRounds = totalRounds,
                        difficultyMode = difficultyMode,
                        customPlayerName = playerName,
                      )
                    isRoomLoading = false
                    res.onSuccess { code -> activeRoomCode = code }
                    res.onFailure { err -> roomError = err.localizedMessage ?: "تعذّر إنشاء الغرفة" }
                  }
                } else {
                  roomError = "سجّل الدخول بحساب Google أولاً لإنشاء غرفة أونلاين"
                }
              },
              onJoinOnlineRoom = { codeOrLink, playerName ->
                val user = Firebase.auth.currentUser
                if (user != null) {
                  coroutineScope.launch(Dispatchers.Main) {
                    isRoomLoading = true
                    roomError = null
                    val res = onlineRoomRepository.joinRoom(user, codeOrLink, playerName)
                    isRoomLoading = false
                    res.onSuccess { code -> activeRoomCode = code }
                    res.onFailure { err -> roomError = err.localizedMessage ?: "تعذّر الانضمام للغرفة" }
                  }
                } else {
                  roomError = "سجّل الدخول بحساب Google أولاً للانضمام للغرفة"
                }
              },
              onLeaveOnlineRoom = {
                val code = activeRoomCode
                activeRoomCode = null
                onlineRoom = null
                roomError = null
                if (!code.isNullOrBlank()) {
                  coroutineScope.launch {
                    onlineRoomRepository.closeOrDeleteRoom(code)
                  }
                }
              },
              onSyncOnlineRoomJson = { updatesJson ->
                val code = activeRoomCode
                if (!code.isNullOrBlank()) {
                  coroutineScope.launch {
                    val res = onlineRoomRepository.syncRoomUpdates(code, updatesJson)
                    res.onFailure { err -> roomError = err.localizedMessage ?: "تعذّر مزامنة الغرفة" }
                  }
                }
              },
              onGetRoomStateJson = { latestRoomStateJson },
              onConsumePendingInvite = {
                val inv = latestPendingInvite ?: ""
                if (inv.isNotEmpty()) onConsumeRoomInvite()
                inv
              },
              onShareInvite = { code, link -> onShareInvite(code, link) },
              onShareText = { title, text -> onShareText(title, text) },
              onCopyToClipboard = { text -> onCopyToClipboard(text) },
              onSubmitQuestionReport = { qId, qLetter, qText, reason, note ->
                coroutineScope.launch(Dispatchers.Main) {
                  val res = questionReportRepository.submitReport(qId, qLetter, qText, reason, note)
                  val payload = JSONObject().apply {
                    put("ok", res.isSuccess)
                    put("error", res.exceptionOrNull()?.localizedMessage ?: "")
                  }.toString()
                  webViewRef?.evaluateJavascript(
                    "window.onAndroidQuestionReportResult && window.onAndroidQuestionReportResult($payload)",
                    null,
                  )
                }
              },
              onSubmitFeedback = { type, text, contact ->
                coroutineScope.launch(Dispatchers.Main) {
                  val res = feedbackAndErrorRepository.submitFeedback(type, text, contact)
                  val payload = JSONObject().apply {
                    put("ok", res.isSuccess)
                    put("error", res.exceptionOrNull()?.localizedMessage ?: "")
                  }.toString()
                  webViewRef?.evaluateJavascript(
                    "window.onAndroidFeedbackResult && window.onAndroidFeedbackResult($payload)",
                    null,
                  )
                }
              },
              onLogClientError = { type, message, page ->
                coroutineScope.launch(Dispatchers.IO) {
                  feedbackAndErrorRepository.logClientError(type, message, page)
                }
              },
              onFetchQuestionReportsAdmin = {
                coroutineScope.launch(Dispatchers.Main) {
                  val res = questionReportRepository.fetchReportsForAdmin()
                  val payload = JSONObject().apply {
                    put("ok", res.isSuccess)
                    put("error", res.exceptionOrNull()?.localizedMessage ?: "")
                    val arr = JSONArray()
                    res.getOrNull()?.forEach { r ->
                      arr.put(
                        JSONObject().apply {
                          put("id", r.id)
                          put("questionId", r.questionId)
                          put("questionLetter", r.questionLetter)
                          put("questionText", r.questionText)
                          put("reason", r.reason)
                          put("reasonLabel", r.reasonLabel)
                          put("note", r.note)
                          put("reviewed", r.reviewed)
                          put("createdAtMs", r.createdAt?.toDate()?.time ?: 0L)
                        }
                      )
                    }
                    put("reports", arr)
                  }.toString()
                  webViewRef?.evaluateJavascript(
                    "window.onAndroidAdminReportsLoaded && window.onAndroidAdminReportsLoaded($payload)",
                    null,
                  )
                }
              },
              onMarkQuestionReportReviewed = { reportId, reviewed ->
                coroutineScope.launch(Dispatchers.Main) {
                  val res = questionReportRepository.markReportReviewed(reportId, reviewed)
                  if (res.isSuccess) {
                    val refreshed = questionReportRepository.fetchReportsForAdmin()
                    val payload = JSONObject().apply {
                      put("ok", refreshed.isSuccess)
                      put("error", refreshed.exceptionOrNull()?.localizedMessage ?: "")
                      val arr = JSONArray()
                      refreshed.getOrNull()?.forEach { r ->
                        arr.put(
                          JSONObject().apply {
                            put("id", r.id)
                            put("questionId", r.questionId)
                            put("questionLetter", r.questionLetter)
                            put("questionText", r.questionText)
                            put("reason", r.reason)
                            put("reasonLabel", r.reasonLabel)
                            put("note", r.note)
                            put("reviewed", r.reviewed)
                            put("createdAtMs", r.createdAt?.toDate()?.time ?: 0L)
                          }
                        )
                      }
                      put("reports", arr)
                    }.toString()
                    webViewRef?.evaluateJavascript(
                      "window.onAndroidAdminReportsLoaded && window.onAndroidAdminReportsLoaded($payload)",
                      null,
                    )
                  }
                }
              },
              onDeleteQuestionReport = { reportId ->
                coroutineScope.launch(Dispatchers.Main) {
                  val res = questionReportRepository.deleteReport(reportId)
                  if (res.isSuccess) {
                    val refreshed = questionReportRepository.fetchReportsForAdmin()
                    val payload = JSONObject().apply {
                      put("ok", refreshed.isSuccess)
                      put("error", refreshed.exceptionOrNull()?.localizedMessage ?: "")
                      val arr = JSONArray()
                      refreshed.getOrNull()?.forEach { r ->
                        arr.put(
                          JSONObject().apply {
                            put("id", r.id)
                            put("questionId", r.questionId)
                            put("questionLetter", r.questionLetter)
                            put("questionText", r.questionText)
                            put("reason", r.reason)
                            put("reasonLabel", r.reasonLabel)
                            put("note", r.note)
                            put("reviewed", r.reviewed)
                            put("createdAtMs", r.createdAt?.toDate()?.time ?: 0L)
                          }
                        )
                      }
                      put("reports", arr)
                    }.toString()
                    webViewRef?.evaluateJavascript(
                      "window.onAndroidAdminReportsLoaded && window.onAndroidAdminReportsLoaded($payload)",
                      null,
                    )
                  }
                }
              },
              onJudgeAnswerWithAi = { requestId, letter, questionText, referenceAnswer, alternativesJson, typedAnswer ->
                val alts =
                  runCatching {
                    val arr = JSONArray(alternativesJson)
                    (0 until arr.length()).mapNotNull { idx -> arr.optString(idx)?.takeIf { s -> s.isNotBlank() } }
                  }.getOrDefault(emptyList())
                coroutineScope.launch(Dispatchers.Main) {
                  answerJudgeViewModel.judgeOnlineAnswer(
                    requestId = requestId,
                    letter = letter,
                    questionText = questionText,
                    referenceAnswer = referenceAnswer,
                    alternatives = alts,
                    typedAnswer = typedAnswer,
                  )
                }
              },
              onPickCustomQuestionsJson = {
                coroutineScope.launch(Dispatchers.Main) {
                  runCatching {
                    openJsonLauncher.launch(arrayOf("application/json", "text/plain", "*/*"))
                  }
                }
              },
              onCreatePresenterRoom = { redColor, blueColor, redTone, blueTone, redName, blueName, boardSize, totalRounds, difficultyMode, presenceMode, foulPenaltyEnabled, autoOpenBuzzer ->
                coroutineScope.launch(Dispatchers.Main) {
                  isPresenterLoading = true
                  presenterError = null
                  val sessionRes = AuthGateway.ensureHostSession(ctx, credentialManager)
                  val hostUser = sessionRes.getOrNull()
                  if (hostUser == null) {
                    isPresenterLoading = false
                    presenterError = sessionRes.exceptionOrNull()?.localizedMessage ?: "يتطلب إنشاء غرفة المقدّم تسجيل الدخول بحساب Google"
                    return@launch
                  }
                  val res = presenterRoomRepository.createRoom(
                    user = hostUser,
                    redColor = redColor,
                    blueColor = blueColor,
                    redTone = redTone,
                    blueTone = blueTone,
                    redName = redName,
                    blueName = blueName,
                    boardSize = boardSize,
                    totalRounds = totalRounds,
                    difficultyMode = difficultyMode,
                    presenceMode = presenceMode,
                    foulPenaltyEnabled = foulPenaltyEnabled,
                    autoOpenBuzzer = autoOpenBuzzer,
                  )
                  isPresenterLoading = false
                  res.onSuccess { code ->
                    presenterRoom = null
                    presenterPlayers = emptyList()
                    activePresenterCode = code
                  }
                  res.onFailure { err ->
                    presenterError = err.localizedMessage ?: "تعذّر إنشاء غرفة المقدّم"
                  }
                }
              },
              onJoinPresenterRoom = { codeOrLink, nickname, preferredTeam ->
                coroutineScope.launch(Dispatchers.Main) {
                  isPresenterLoading = true
                  presenterError = null
                  val sessionRes = AuthGateway.ensurePresenterPlayerSession(ctx, credentialManager)
                  val joinUser = sessionRes.getOrNull()
                  if (joinUser == null) {
                    isPresenterLoading = false
                    presenterError = sessionRes.exceptionOrNull()?.localizedMessage ?: "تعذّر إتمام الجلسة للانضمام"
                    return@launch
                  }
                  val res = presenterRoomRepository.joinRoom(
                    user = joinUser,
                    rawCodeOrLink = codeOrLink,
                    rawNickname = nickname,
                    preferredTeam = preferredTeam,
                  )
                  isPresenterLoading = false
                  res.onSuccess { code ->
                    presenterRoom = null
                    presenterPlayers = emptyList()
                    activePresenterCode = code
                  }
                  res.onFailure { err ->
                    presenterError = err.localizedMessage ?: "تعذّر الانضمام إلى الغرفة"
                  }
                }
              },
              onLeavePresenterRoom = {
                val code = activePresenterCode
                activePresenterCode = null
                presenterRoom = null
                presenterPlayers = emptyList()
                presenterHostState = null
                presenterSubmissions = emptyList()
                presenterError = null
                if (!code.isNullOrBlank()) {
                  coroutineScope.launch {
                    presenterRoomRepository.closeOrLeaveRoom(code)
                  }
                }
              },
              onSyncPresenterRoomJson = { updatesJson ->
                val code = activePresenterCode
                if (!code.isNullOrBlank()) {
                  coroutineScope.launch {
                    val res = presenterRoomRepository.syncHostRoomJson(code, updatesJson)
                    res.onFailure { err -> presenterError = err.localizedMessage ?: "تعذّر تحديث حالة الغرفة" }
                  }
                }
              },
              onSavePresenterPrivateQuestion = { jsonStr ->
                val code = activePresenterCode
                if (!code.isNullOrBlank()) {
                  coroutineScope.launch {
                    presenterRoomRepository.savePrivateHostQuestion(code, jsonStr)
                  }
                }
              },
              onMovePresenterPlayer = { targetUid, targetTeam ->
                val code = activePresenterCode
                if (!code.isNullOrBlank()) {
                  coroutineScope.launch {
                    val res = presenterRoomRepository.movePlayerTeam(code, targetUid, targetTeam)
                    res.onFailure { err -> presenterError = err.localizedMessage ?: "تعذّر نقل اللاعب" }
                  }
                }
              },
              onKickPresenterPlayer = { targetUid ->
                val code = activePresenterCode
                if (!code.isNullOrBlank()) {
                  coroutineScope.launch {
                    val res = presenterRoomRepository.kickPlayer(code, targetUid)
                    res.onFailure { err -> presenterError = err.localizedMessage ?: "تعذّر طرد اللاعب" }
                  }
                }
              },
              onClaimPresenterBuzz = { playerName, team ->
                val code = activePresenterCode
                if (!code.isNullOrBlank()) {
                  coroutineScope.launch(Dispatchers.Main) {
                    val res = presenterRoomRepository.claimFirstBuzz(code, playerName, team)
                    val payload = JSONObject().apply {
                      put("ok", res.isSuccess)
                      put("won", res.getOrDefault(false))
                      put("error", res.exceptionOrNull()?.localizedMessage ?: "")
                    }.toString()
                    webViewRef?.evaluateJavascript(
                      "window.onAndroidPresenterBuzzResult && window.onAndroidPresenterBuzzResult($payload)",
                      null,
                    )
                  }
                }
              },
              onSubmitPresenterAbsentAnswer = { buzzToken, playerName, team, answerText ->
                val code = activePresenterCode
                if (!code.isNullOrBlank()) {
                  coroutineScope.launch(Dispatchers.Main) {
                    val res = presenterRoomRepository.submitAbsentAnswer(code, buzzToken, playerName, team, answerText)
                    val payload = JSONObject().apply {
                      put("ok", res.isSuccess)
                      put("error", res.exceptionOrNull()?.localizedMessage ?: "")
                    }.toString()
                    webViewRef?.evaluateJavascript(
                      "window.onAndroidPresenterSubmitResult && window.onAndroidPresenterSubmitResult($payload)",
                      null,
                    )
                  }
                }
              },
              onUpdatePresenterPresence = { connected, foulUntilMs ->
                val code = activePresenterCode
                if (!code.isNullOrBlank()) {
                  coroutineScope.launch {
                    presenterRoomRepository.updatePlayerPresence(
                      roomCode = code,
                      connected = connected,
                      foulUntilMs = if (foulUntilMs >= 0L) foulUntilMs else null,
                    )
                  }
                }
              },
              onSetPresenterPlayerReady = { ready ->
                val code = activePresenterCode
                if (!code.isNullOrBlank()) {
                  coroutineScope.launch {
                    val res = presenterRoomRepository.updatePlayerReady(code, ready)
                    res.onFailure { err -> presenterError = err.localizedMessage ?: "تعذّر تحديث حالة الجاهزية" }
                  }
                }
              },
              onResetPresenterPlayersReady = {
                val code = activePresenterCode
                if (!code.isNullOrBlank()) {
                  coroutineScope.launch {
                    presenterRoomRepository.resetAllPlayersReady(code)
                  }
                }
              },
              onSyncPresenterTeamSetup = { team, name, color, tone ->
                val code = activePresenterCode
                if (!code.isNullOrBlank()) {
                  coroutineScope.launch {
                    val res = presenterRoomRepository.syncPlayerTeamSetup(code, team, name, color, tone)
                    res.onFailure { err -> presenterError = err.localizedMessage ?: "تعذّر حفظ إعدادات الفريق" }
                  }
                }
              },
              onGetPresenterStateJson = { latestPresenterStateJson },
              onConsumePendingPresenterInvite = {
                val inv = latestPendingPresenterInvite ?: ""
                if (inv.isNotEmpty()) onConsumePresenterInvite()
                inv
              },
            ),
            "AndroidBridge",
          )

          webViewClient =
            object : WebViewClient() {
              override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?,
              ): Boolean {
                val url = request?.url?.toString() ?: return true
                return !url.startsWith("file:///android_asset/")
              }

              override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                val snapshot = latestAuthStateJson
                val roomSnapshot = latestRoomStateJson
                val presenterSnapshot = latestPresenterStateJson
                view?.evaluateJavascript(
                  "window.onAndroidAuthState && window.onAndroidAuthState($snapshot)",
                  null,
                )
                view?.evaluateJavascript(
                  "window.onAndroidRoomState && window.onAndroidRoomState($roomSnapshot)",
                  null,
                )
                view?.evaluateJavascript(
                  "window.onAndroidPresenterState && window.onAndroidPresenterState($presenterSnapshot)",
                  null,
                )
                val invite = latestPendingInvite
                if (!invite.isNullOrBlank()) {
                  val quoted = JSONObject.quote(invite)
                  view?.evaluateJavascript(
                    "window.onAndroidRoomInvite && window.onAndroidRoomInvite($quoted)",
                    null,
                  )
                }
                val pInvite = latestPendingPresenterInvite
                if (!pInvite.isNullOrBlank()) {
                  val quoted = JSONObject.quote(pInvite)
                  view?.evaluateJavascript(
                    "window.onAndroidPresenterInvite && window.onAndroidPresenterInvite($quoted)",
                    null,
                  )
                }
              }
            }
          webChromeClient =
            object : WebChromeClient() {
              override fun onShowFileChooser(
                webView: WebView?,
                filePathCallbackParam: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
              ): Boolean {
                filePathCallback?.onReceiveValue(null)
                filePathCallback = null
                filePathCallbackParam?.onReceiveValue(null)
                return false
              }
            }

          loadUrl("file:///android_asset/index.html")
          webViewRef = this
        }
      },
      update = { webView ->
        webViewRef = webView
        webView.setBackgroundColor(webViewBgInt)
      },
    )
  }
}

class AndroidHiveBridge(
  private val context: Context,
  private val onSetFullscreen: (Boolean) -> Unit,
  private val onSetInGameScreen: (Boolean) -> Unit,
  private val onSetScreenOrientation: (String) -> Unit,
  private val onSetTheme: (String) -> Unit,
  private val onExportJson: (String, String) -> Unit,
  private val onRequestGoogleSignIn: () -> Unit,
  private val onRequestSignOut: () -> Unit,
  private val onRequestDeleteAccount: () -> Unit,
  private val onGetAuthStateJson: () -> String,
  private val onRecordMatchStarted: () -> Unit,
  private val onRecordMatchResult: (String, String, String, String, Int, Long, Int, Int) -> Unit,
  private val onDeleteMatchRecord: (String) -> Unit,
  private val onCreateOnlineRoom: (String, String, String, String, Int, Int, String, String) -> Unit,
  private val onJoinOnlineRoom: (String, String) -> Unit,
  private val onLeaveOnlineRoom: () -> Unit,
  private val onSyncOnlineRoomJson: (String) -> Unit,
  private val onGetRoomStateJson: () -> String,
  private val onConsumePendingInvite: () -> String,
  private val onShareInvite: (String, String) -> Unit,
  private val onShareText: (String, String) -> Unit,
  private val onCopyToClipboard: (String) -> Unit,
  private val onSubmitQuestionReport: (String, String, String, String, String) -> Unit,
  private val onSubmitFeedback: (String, String, String) -> Unit,
  private val onLogClientError: (String, String, String) -> Unit,
  private val onFetchQuestionReportsAdmin: () -> Unit,
  private val onMarkQuestionReportReviewed: (String, Boolean) -> Unit,
  private val onDeleteQuestionReport: (String) -> Unit,
  private val onJudgeAnswerWithAi: (String, String, String, String, String, String) -> Unit,
  private val onPickCustomQuestionsJson: () -> Unit,
  private val onCreatePresenterRoom: (String, String, String, String, String, String, Int, Int, String, String, Boolean, Boolean) -> Unit,
  private val onJoinPresenterRoom: (String, String, String) -> Unit,
  private val onLeavePresenterRoom: () -> Unit,
  private val onSyncPresenterRoomJson: (String) -> Unit,
  private val onSavePresenterPrivateQuestion: (String) -> Unit,
  private val onMovePresenterPlayer: (String, String) -> Unit,
  private val onKickPresenterPlayer: (String) -> Unit,
  private val onClaimPresenterBuzz: (String, String) -> Unit,
  private val onSubmitPresenterAbsentAnswer: (String, String, String, String) -> Unit,
  private val onUpdatePresenterPresence: (Boolean, Long) -> Unit,
  private val onSetPresenterPlayerReady: (Boolean) -> Unit,
  private val onResetPresenterPlayersReady: () -> Unit,
  private val onSyncPresenterTeamSetup: (String, String, String, String) -> Unit,
  private val onGetPresenterStateJson: () -> String,
  private val onConsumePendingPresenterInvite: () -> String,
) {
  private val prefs by lazy {
    context.applicationContext.getSharedPreferences("letterhive_prefs", Context.MODE_PRIVATE)
  }
  @JavascriptInterface
  fun vibrate(durationMs: Long) {
    val safeDuration = durationMs.coerceIn(10L, 400L)
    runCatching {
      val vibrator =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          val manager =
            context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
          manager?.defaultVibrator
        } else {
          @Suppress("DEPRECATION")
          context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
      if (vibrator?.hasVibrator() == true) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          vibrator.vibrate(
            VibrationEffect.createOneShot(safeDuration, VibrationEffect.DEFAULT_AMPLITUDE)
          )
        } else {
          @Suppress("DEPRECATION")
          vibrator.vibrate(safeDuration)
        }
      }
    }
  }

  @JavascriptInterface
  fun setFullscreen(enabled: Boolean) {
    onSetFullscreen(enabled)
  }

  @JavascriptInterface
  fun setInGameScreen(active: Boolean) {
    onSetInGameScreen(active)
  }

  @JavascriptInterface
  fun setScreenOrientation(mode: String) {
    onSetScreenOrientation(mode)
  }

  @JavascriptInterface
  fun setTheme(theme: String) {
    onSetTheme(theme)
  }

  @JavascriptInterface
  fun exportJson(filename: String, jsonContent: String) {
    onExportJson(filename, jsonContent)
  }

  @JavascriptInterface
  fun requestGoogleSignIn() {
    onRequestGoogleSignIn()
  }

  @JavascriptInterface
  fun requestSignOut() {
    onRequestSignOut()
  }

  @JavascriptInterface
  fun requestDeleteAccount() {
    onRequestDeleteAccount()
  }

  @JavascriptInterface
  fun getAuthStateJson(): String {
    return onGetAuthStateJson()
  }

  @JavascriptInterface
  fun recordMatchStarted() {
    onRecordMatchStarted()
  }

  @JavascriptInterface
  fun recordMatchResult(
    winnerTeam: String,
    winnerName: String,
    redName: String,
    blueName: String,
    boardSize: Int,
    durationSeconds: Long,
    redCorrect: Int,
    blueCorrect: Int,
  ) {
    onRecordMatchResult(
      winnerTeam,
      winnerName,
      redName,
      blueName,
      boardSize,
      durationSeconds,
      redCorrect,
      blueCorrect,
    )
  }

  @JavascriptInterface
  fun deleteMatchRecord(matchId: String) {
    onDeleteMatchRecord(matchId)
  }

  @JavascriptInterface
  fun createOnlineRoom(
    redColor: String,
    blueColor: String,
    redTone: String,
    blueTone: String,
    boardSize: Int,
    totalRounds: Int,
    difficultyMode: String,
  ) {
    onCreateOnlineRoom(redColor, blueColor, redTone, blueTone, boardSize, totalRounds, difficultyMode, "")
  }

  @JavascriptInterface
  fun createOnlineRoomWithName(
    redColor: String,
    blueColor: String,
    redTone: String,
    blueTone: String,
    boardSize: Int,
    totalRounds: Int,
    difficultyMode: String,
    playerName: String,
  ) {
    onCreateOnlineRoom(redColor, blueColor, redTone, blueTone, boardSize, totalRounds, difficultyMode, playerName)
  }

  @JavascriptInterface
  fun joinOnlineRoom(codeOrLink: String) {
    onJoinOnlineRoom(codeOrLink, "")
  }

  @JavascriptInterface
  fun joinOnlineRoomWithName(codeOrLink: String, playerName: String) {
    onJoinOnlineRoom(codeOrLink, playerName)
  }

  @JavascriptInterface
  fun leaveOnlineRoom() {
    onLeaveOnlineRoom()
  }

  @JavascriptInterface
  fun syncOnlineRoomJson(updatesJson: String) {
    onSyncOnlineRoomJson(updatesJson)
  }

  @JavascriptInterface
  fun getRoomStateJson(): String {
    return onGetRoomStateJson()
  }

  @JavascriptInterface
  fun consumePendingRoomInvite(): String {
    return onConsumePendingInvite()
  }

  @JavascriptInterface
  fun shareRoomInvite(roomCode: String, shareLink: String) {
    onShareInvite(roomCode, shareLink)
  }

  @JavascriptInterface
  fun shareText(title: String, text: String) {
    onShareText(title, text)
  }

  @JavascriptInterface
  fun copyToClipboard(text: String) {
    onCopyToClipboard(text)
  }

  @JavascriptInterface
  fun submitQuestionReport(
    questionId: String,
    questionLetter: String,
    questionText: String,
    reason: String,
    note: String,
  ) {
    onSubmitQuestionReport(questionId, questionLetter, questionText, reason, note)
  }

  @JavascriptInterface
  fun submitFeedback(type: String, text: String, contact: String) {
    onSubmitFeedback(type, text, contact)
  }

  @JavascriptInterface
  fun logClientError(type: String, message: String, page: String) {
    onLogClientError(type, message, page)
  }

  @JavascriptInterface
  fun fetchQuestionReportsAdmin() {
    onFetchQuestionReportsAdmin()
  }

  @JavascriptInterface
  fun markQuestionReportReviewed(reportId: String, reviewed: Boolean) {
    onMarkQuestionReportReviewed(reportId, reviewed)
  }

  @JavascriptInterface
  fun deleteQuestionReport(reportId: String) {
    onDeleteQuestionReport(reportId)
  }

  @JavascriptInterface
  fun judgeAnswerWithAi(
    requestId: String,
    letter: String,
    questionText: String,
    referenceAnswer: String,
    alternativesJson: String,
    typedAnswer: String,
  ) {
    onJudgeAnswerWithAi(
      requestId,
      letter,
      questionText,
      referenceAnswer,
      alternativesJson,
      typedAnswer,
    )
  }

  @JavascriptInterface
  fun hasSeenHowToPlay(): Boolean {
    return prefs.getBoolean("seen_how_to_play", false)
  }

  @JavascriptInterface
  fun markHowToPlaySeen() {
    prefs.edit().putBoolean("seen_how_to_play", true).apply()
  }

  @JavascriptInterface
  fun pickCustomQuestionsJson() {
    onPickCustomQuestionsJson()
  }

  @JavascriptInterface
  fun getCustomQuestionsJson(): String {
    return prefs.getString("custom_questions_json", "[]") ?: "[]"
  }

  @JavascriptInterface
  fun saveCustomQuestionsJson(jsonStr: String) {
    val safeJson = if (jsonStr.length <= 2 * 1024 * 1024) jsonStr else "[]"
    prefs.edit().putString("custom_questions_json", safeJson).apply()
  }

  @JavascriptInterface
  fun createPresenterRoom(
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
  ) {
    onCreatePresenterRoom(
      redColor,
      blueColor,
      redTone,
      blueTone,
      redName,
      blueName,
      boardSize,
      totalRounds,
      difficultyMode,
      presenceMode,
      foulPenaltyEnabled,
      autoOpenBuzzer,
    )
  }

  @JavascriptInterface
  fun joinPresenterRoom(codeOrLink: String, nickname: String, preferredTeam: String) {
    onJoinPresenterRoom(codeOrLink, nickname, preferredTeam)
  }

  @JavascriptInterface
  fun leavePresenterRoom() {
    onLeavePresenterRoom()
  }

  @JavascriptInterface
  fun syncPresenterRoomJson(updatesJson: String) {
    onSyncPresenterRoomJson(updatesJson)
  }

  @JavascriptInterface
  fun savePresenterPrivateQuestion(jsonStr: String) {
    onSavePresenterPrivateQuestion(jsonStr)
  }

  @JavascriptInterface
  fun movePresenterPlayer(targetUid: String, targetTeam: String) {
    onMovePresenterPlayer(targetUid, targetTeam)
  }

  @JavascriptInterface
  fun kickPresenterPlayer(targetUid: String) {
    onKickPresenterPlayer(targetUid)
  }

  @JavascriptInterface
  fun claimPresenterBuzz(playerName: String, team: String) {
    onClaimPresenterBuzz(playerName, team)
  }

  @JavascriptInterface
  fun submitPresenterAbsentAnswer(
    buzzToken: String,
    playerName: String,
    team: String,
    answerText: String,
  ) {
    onSubmitPresenterAbsentAnswer(buzzToken, playerName, team, answerText)
  }

  @JavascriptInterface
  fun updatePresenterPresence(connected: Boolean, foulUntilMs: Long) {
    onUpdatePresenterPresence(connected, foulUntilMs)
  }

  @JavascriptInterface
  fun setPresenterPlayerReady(ready: Boolean) {
    onSetPresenterPlayerReady(ready)
  }

  @JavascriptInterface
  fun resetPresenterPlayersReady() {
    onResetPresenterPlayersReady()
  }

  @JavascriptInterface
  fun syncPresenterTeamSetup(team: String, name: String, color: String, tone: String) {
    onSyncPresenterTeamSetup(team, name, color, tone)
  }

  @JavascriptInterface
  fun getPresenterStateJson(): String {
    return onGetPresenterStateJson()
  }

  @JavascriptInterface
  fun consumePendingPresenterInvite(): String {
    return onConsumePendingPresenterInvite()
  }
}
