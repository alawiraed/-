// Web Firebase Bridge for خلية الحروف (runs only when opened in a browser without AndroidBridge)
(function initWebHiveBridge() {
  if (window.AndroidBridge) return;

  const FIREBASE_CONFIG = {
    apiKey: "AIzaSyAXFTNin45YIwAVMNBLKgn80ejlnzzY4fo",
    authDomain: "gen-lang-client-0003633829.firebaseapp.com",
    projectId: "gen-lang-client-0003633829",
    storageBucket: "gen-lang-client-0003633829.firebasestorage.app",
    messagingSenderId: "780220880208",
  };
  const DATABASE_ID = "ai-studio-android-47db4346-63d0-4a86-8473-e79459844bfe";
  const SDK_VER = "10.14.1";

  const VALID_COLORS = new Set(["red", "blue", "green", "orange", "purple", "lilac", "pink", "teal", "gold"]);
  const VALID_TONES = new Set(["deep_horn", "classic_low", "warm_mid", "chime_dual", "arcade_sharp", "crystal_bell"]);
  const VALID_STATUSES = new Set(["waiting", "ready", "playing", "finished"]);
  const VALID_PHASES = new Set(["pick_cell", "question", "buzz_open", "answering", "resolved", "win"]);
  const VALID_SKIP_STATUSES = new Set(["", "pending", "rejected"]);
  const VALID_QUICK_MSG_KEYS = new Set(["", "ready", "gl", "nice", "hurry", "clap", "wow", "laugh", "gg"]);
  const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const PRESENTER_CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

  let sdk = null;
  let app = null;
  let auth = null;
  let db = null;
  let provider = null;
  let initPromise = null;

  let currentUser = null;
  let userProfile = null;
  let matchHistory = [];
  let isAuthLoading = false;
  let authError = "";

  let activeRoomCode = "";
  let onlineRoom = null;
  let isRoomLoading = false;
  let roomError = "";

  let unsubProfile = null;
  let unsubHistory = null;
  let unsubRoom = null;
  const INVITE_SESSION_KEY = "lh_pending_room_invite";
  const PRESENTER_INVITE_SESSION_KEY = "lh_pending_presenter_invite";
  const ACTIVE_ONLINE_ROOM_KEY = "lh_active_online_room";
  const ACTIVE_PRESENTER_ROOM_KEY = "lh_active_presenter_room";
  const MAX_OPEN_PRESENTER_ROOMS = 3;
  const STALE_PRESENTER_AGE_MS = 4 * 60 * 60 * 1000;
  const PRESENTER_TTL_MS = 24 * 60 * 60 * 1000;
  const CLOSED_PRESENTER_TTL_MS = 60 * 60 * 1000;

  let activePresenterCode = "";
  let presenterRoom = null;
  let presenterPlayers = [];
  let presenterHostState = null;
  let presenterSubmissions = [];
  let isPresenterLoading = false;
  let presenterError = "";
  let needsPresenterPresenceRestore = false;
  let unsubPresenterRoom = null;
  let unsubPresenterPlayers = null;
  let unsubPresenterHostState = null;
  let unsubPresenterSubs = null;

  function extractRoomCode(rawInput) {
    if (!rawInput || typeof rawInput !== "string") return "";
    const trimmed = rawInput.trim();
    const qMatch = trimmed.match(/[?&#]room=([A-Za-z0-9]{6})/);
    if (qMatch) return qMatch[1].toUpperCase();
    const pMatch = trimmed.match(/room\/([A-Za-z0-9]{6})/);
    if (pMatch) return pMatch[1].toUpperCase();
    const upper = trimmed.toUpperCase();
    return /^[A-Z0-9]{6}$/.test(upper) ? upper : "";
  }

  function extractPresenterCode(rawInput) {
    if (!rawInput || typeof rawInput !== "string") return "";
    const trimmed = rawInput.trim();
    const qMatch = trimmed.match(/[?&#]p_room=([A-Za-z0-9]{6})/);
    if (qMatch) {
      const c = qMatch[1].toUpperCase();
      return /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/.test(c) ? c : "";
    }
    const pMatch = trimmed.match(/presenter\/([A-Za-z0-9]{6})/);
    if (pMatch) {
      const c = pMatch[1].toUpperCase();
      return /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/.test(c) ? c : "";
    }
    const upper = trimmed.toUpperCase();
    return /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/.test(upper) ? upper : "";
  }

  function readStoredInvite() {
    try {
      return extractRoomCode(sessionStorage.getItem(INVITE_SESSION_KEY) || "");
    } catch (_) {
      return "";
    }
  }

  function saveStoredInvite(rawCode) {
    const clean = extractRoomCode(rawCode || "");
    try {
      if (clean) sessionStorage.setItem(INVITE_SESSION_KEY, clean);
    } catch (_) {}
    return clean;
  }

  function clearStoredInvite() {
    try {
      sessionStorage.removeItem(INVITE_SESSION_KEY);
    } catch (_) {}
  }

  function readStoredPresenterInvite() {
    try {
      return extractPresenterCode(sessionStorage.getItem(PRESENTER_INVITE_SESSION_KEY) || "");
    } catch (_) {
      return "";
    }
  }

  function saveStoredPresenterInvite(rawCode) {
    const clean = extractPresenterCode(rawCode || "");
    try {
      if (clean) sessionStorage.setItem(PRESENTER_INVITE_SESSION_KEY, clean);
    } catch (_) {}
    return clean;
  }

  function clearStoredPresenterInvite() {
    try {
      sessionStorage.removeItem(PRESENTER_INVITE_SESSION_KEY);
    } catch (_) {}
  }

  function readActiveOnlineRoomCode() {
    try {
      return extractRoomCode(sessionStorage.getItem(ACTIVE_ONLINE_ROOM_KEY) || "");
    } catch (_) {
      return "";
    }
  }

  function saveActiveOnlineRoomCode(rawCode) {
    const clean = extractRoomCode(rawCode || "");
    try {
      if (clean) sessionStorage.setItem(ACTIVE_ONLINE_ROOM_KEY, clean);
    } catch (_) {}
    return clean;
  }

  function clearActiveOnlineRoomCode() {
    try {
      sessionStorage.removeItem(ACTIVE_ONLINE_ROOM_KEY);
    } catch (_) {}
  }

  function readActivePresenterRoomCode() {
    try {
      return extractPresenterCode(sessionStorage.getItem(ACTIVE_PRESENTER_ROOM_KEY) || "");
    } catch (_) {
      return "";
    }
  }

  function saveActivePresenterRoomCode(rawCode) {
    const clean = extractPresenterCode(rawCode || "");
    try {
      if (clean) sessionStorage.setItem(ACTIVE_PRESENTER_ROOM_KEY, clean);
    } catch (_) {}
    return clean;
  }

  function clearActivePresenterRoomCode() {
    try {
      sessionStorage.removeItem(ACTIVE_PRESENTER_ROOM_KEY);
    } catch (_) {}
  }

  const urlOnlineInv = extractRoomCode(window.location.search || "") || extractRoomCode(window.location.hash || "");
  const initialSavedOnline = readActiveOnlineRoomCode();
  let pendingInvite = urlOnlineInv || readStoredInvite();
  if (urlOnlineInv && initialSavedOnline && urlOnlineInv !== initialSavedOnline) {
    clearActiveOnlineRoomCode();
  } else if (initialSavedOnline && (!pendingInvite || pendingInvite === initialSavedOnline)) {
    pendingInvite = "";
    clearStoredInvite();
    isRoomLoading = true;
  }
  if (pendingInvite) saveStoredInvite(pendingInvite);

  const urlPresenterInv = extractPresenterCode(window.location.search || "") || extractPresenterCode(window.location.hash || "");
  const initialSavedPresenter = readActivePresenterRoomCode();
  let pendingPresenterInvite = urlPresenterInv || readStoredPresenterInvite();
  if (urlPresenterInv && initialSavedPresenter && urlPresenterInv !== initialSavedPresenter) {
    clearActivePresenterRoomCode();
  } else if (initialSavedPresenter && (!pendingPresenterInvite || pendingPresenterInvite === initialSavedPresenter)) {
    pendingPresenterInvite = "";
    clearStoredPresenterInvite();
    isPresenterLoading = true;
  }
  if (pendingPresenterInvite) saveStoredPresenterInvite(pendingPresenterInvite);

  /**
   * Isolated web auth boundary. Switching player join auth later requires changing
   * only AuthGateway.ensurePresenterPlayerSession.
   */
  const AuthGateway = {
    async signInWithGoogle() {
      if (sdk && auth && provider) {
        if (auth.currentUser && !auth.currentUser.isAnonymous) return auth.currentUser;
        try {
          const cred = await sdk.signInWithPopup(auth, provider);
          if (cred && cred.user) {
            currentUser = cred.user;
            return cred.user;
          }
        } catch (popupErr) {
          if (popupErr && popupErr.code === "auth/popup-blocked") {
            try {
              sessionStorage.setItem("lh_pending_redirect", "1");
              if (pendingInvite) saveStoredInvite(pendingInvite);
              if (pendingPresenterInvite) saveStoredPresenterInvite(pendingPresenterInvite);
            } catch (_) {}
            await sdk.signInWithRedirect(auth, provider);
            return null;
          }
          throw new Error(formatWebAuthError(popupErr));
        }
        throw new Error("تعذّر إتمام تسجيل الدخول بحساب Google");
      }
      await ensureFirebase();
      if (auth.currentUser && !auth.currentUser.isAnonymous) return auth.currentUser;
      try {
        const cred = await sdk.signInWithPopup(auth, provider);
        if (cred && cred.user) {
          currentUser = cred.user;
          return cred.user;
        }
      } catch (popupErr) {
        if (popupErr && popupErr.code === "auth/popup-blocked") {
          try {
            sessionStorage.setItem("lh_pending_redirect", "1");
            if (pendingInvite) saveStoredInvite(pendingInvite);
            if (pendingPresenterInvite) saveStoredPresenterInvite(pendingPresenterInvite);
          } catch (_) {}
          await sdk.signInWithRedirect(auth, provider);
          return null;
        }
        throw new Error(formatWebAuthError(popupErr));
      }
      throw new Error("تعذّر إتمام تسجيل الدخول بحساب Google");
    },

    async ensureHostSession() {
      if (!sdk || !auth || !provider) await ensureFirebase();
      const u = auth.currentUser;
      if (u && !u.isAnonymous) return u;
      return this.signInWithGoogle();
    },

    async ensurePresenterPlayerSession() {
      if (!sdk || !auth || !provider) await ensureFirebase();
      if (auth.currentUser) return auth.currentUser;
      return this.signInWithGoogle();
    },
  };

  function displayNameFor(user) {
    if (!user) return "لاعب";
    const dn = (user.displayName || "").trim();
    if (dn) return dn.slice(0, 60);
    const emailPrefix = (user.email || "").split("@")[0].trim();
    if (emailPrefix) return emailPrefix.slice(0, 60);
    return "لاعب";
  }

  function tsToMs(val) {
    if (!val) return 0;
    if (typeof val.toMillis === "function") return val.toMillis();
    if (typeof val.toDate === "function") return val.toDate().getTime();
    if (typeof val.seconds === "number") return val.seconds * 1000;
    return 0;
  }

  function buildAuthState() {
    const name =
      (userProfile && userProfile.displayName) ||
      (currentUser && (currentUser.displayName || (currentUser.email || "").split("@")[0])) ||
      "";
    const totalDuration = matchHistory.reduce((acc, m) => acc + (Number(m.durationSeconds) || 0), 0);
    const avgDuration = matchHistory.length > 0 ? Math.floor(totalDuration / matchHistory.length) : 0;
    const redWins = matchHistory.filter((m) => m.winnerTeam === "red").length;
    const blueWins = matchHistory.filter((m) => m.winnerTeam === "blue").length;

    return {
      signedIn: Boolean(currentUser),
      uid: currentUser ? currentUser.uid : "",
      displayName: name,
      email: (userProfile && userProfile.email) || (currentUser && currentUser.email) || "",
      matchesPlayed: (userProfile && Number(userProfile.matchesPlayed)) || 0,
      winsCount: matchHistory.length,
      redWins,
      blueWins,
      totalDurationSeconds: totalDuration,
      avgDurationSeconds: avgDuration,
      matches: matchHistory.map((m) => ({
        id: m.id,
        winnerTeam: m.winnerTeam || "red",
        winnerName: m.winnerName || "",
        redName: m.redName || "",
        blueName: m.blueName || "",
        boardSize: Number(m.boardSize) || 5,
        durationSeconds: Number(m.durationSeconds) || 0,
        redCorrect: Number(m.redCorrect) || 0,
        blueCorrect: Number(m.blueCorrect) || 0,
        createdAtMs: tsToMs(m.createdAt),
      })),
      isLoading: isAuthLoading,
      error: authError || "",
    };
  }

  function buildRoomState() {
    const code = (onlineRoom && onlineRoom.roomCode) || activeRoomCode || "";
    const uid = currentUser ? currentUser.uid : "";
    let mySlot = "";
    if (onlineRoom && uid) {
      if (onlineRoom.hostUid === uid) mySlot = "red";
      else if (onlineRoom.guestUid === uid) mySlot = "blue";
    }
    const baseUrl = window.location.origin && window.location.origin !== "null"
      ? `${window.location.origin}${window.location.pathname}`
      : "";
    const shareLink = code && baseUrl ? `${baseUrl}?room=${code}` : "";

    return {
      active: Boolean(onlineRoom && onlineRoom.status !== "finished"),
      roomCode: code,
      shareLink,
      deepLink: code ? `letterhive://room/${code}` : "",
      mySlot,
      isHost: Boolean(onlineRoom && uid && onlineRoom.hostUid === uid),
      hostUid: (onlineRoom && onlineRoom.hostUid) || "",
      hostName: (onlineRoom && onlineRoom.hostName) || "",
      guestUid: (onlineRoom && onlineRoom.guestUid) || "",
      guestName: (onlineRoom && onlineRoom.guestName) || "",
      status: (onlineRoom && onlineRoom.status) || "",
      hostReady: Boolean(onlineRoom && onlineRoom.hostReady),
      guestReady: Boolean(onlineRoom && onlineRoom.guestReady),
      redName: (onlineRoom && onlineRoom.redName) || "",
      blueName: (onlineRoom && onlineRoom.blueName) || "",
      redColor: (onlineRoom && onlineRoom.redColor) || "purple",
      blueColor: (onlineRoom && onlineRoom.blueColor) || "lilac",
      redTone: (onlineRoom && onlineRoom.redTone) || "classic_low",
      blueTone: (onlineRoom && onlineRoom.blueTone) || "crystal_bell",
      boardSize: (onlineRoom && Number(onlineRoom.boardSize)) || 5,
      difficultyMode: (onlineRoom && typeof onlineRoom.difficultyMode === "string" && ["1", "2", "3", "progressive"].includes(onlineRoom.difficultyMode)) ? onlineRoom.difficultyMode : "progressive",
      totalRounds: (onlineRoom && Number(onlineRoom.totalRounds)) || 1,
      currentRound: (onlineRoom && Number(onlineRoom.currentRound)) || 1,
      redRoundWins: (onlineRoom && Number(onlineRoom.redRoundWins)) || 0,
      blueRoundWins: (onlineRoom && Number(onlineRoom.blueRoundWins)) || 0,
      gamePhase: (onlineRoom && onlineRoom.gamePhase) || "pick_cell",
      turn: (onlineRoom && onlineRoom.turn) || "red",
      boardLetters: (onlineRoom && Array.isArray(onlineRoom.boardLetters)) ? onlineRoom.boardLetters : [],
      boardOwners: (onlineRoom && Array.isArray(onlineRoom.boardOwners)) ? onlineRoom.boardOwners : [],
      selectedR: onlineRoom && typeof onlineRoom.selectedR === "number" ? onlineRoom.selectedR : -1,
      selectedC: onlineRoom && typeof onlineRoom.selectedC === "number" ? onlineRoom.selectedC : -1,
      questionId: (onlineRoom && onlineRoom.questionId) || "",
      questionLetter: (onlineRoom && onlineRoom.questionLetter) || "",
      questionType: (onlineRoom && onlineRoom.questionType) || "",
      questionText: (onlineRoom && onlineRoom.questionText) || "",
      questionAnswer: (onlineRoom && onlineRoom.questionAnswer) || "",
      buzzWinner: (onlineRoom && onlineRoom.buzzWinner) || "",
      buzzOpenedAtMs: (onlineRoom && Number(onlineRoom.buzzOpenedAtMs)) || 0,
      lockedRed: Boolean(onlineRoom && onlineRoom.lockedRed),
      lockedBlue: Boolean(onlineRoom && onlineRoom.lockedBlue),
      redSkips: onlineRoom && typeof onlineRoom.redSkips === "number" ? onlineRoom.redSkips : 2,
      blueSkips: onlineRoom && typeof onlineRoom.blueSkips === "number" ? onlineRoom.blueSkips : 2,
      redCorrect: (onlineRoom && Number(onlineRoom.redCorrect)) || 0,
      blueCorrect: (onlineRoom && Number(onlineRoom.blueCorrect)) || 0,
      answerRevealed: Boolean(onlineRoom && onlineRoom.answerRevealed),
      winnerTeam: (onlineRoom && onlineRoom.winnerTeam) || "",
      winningPath: (onlineRoom && Array.isArray(onlineRoom.winningPath)) ? onlineRoom.winningPath : [],
      matchStartedAtMs: (onlineRoom && Number(onlineRoom.matchStartedAtMs)) || 0,
      questionStartedAtMs: (onlineRoom && Number(onlineRoom.questionStartedAtMs)) || 0,
      skipRequestStatus: (onlineRoom && onlineRoom.skipRequestStatus) || "",
      skipRequestBy: (onlineRoom && onlineRoom.skipRequestBy) || "",
      quickMsgId: (onlineRoom && onlineRoom.quickMsgId) || "",
      quickMsgKey: (onlineRoom && onlineRoom.quickMsgKey) || "",
      quickMsgSender: (onlineRoom && onlineRoom.quickMsgSender) || "",
      quickMsgText: (onlineRoom && onlineRoom.quickMsgText) || "",
      submittedAnswer: (onlineRoom && onlineRoom.submittedAnswer) || "",
      revengeRequestStatus: (onlineRoom && onlineRoom.revengeRequestStatus) || "",
      revengeRequestBy: (onlineRoom && onlineRoom.revengeRequestBy) || "",
      revengeRequestFromName: (onlineRoom && onlineRoom.revengeRequestFromName) || "",
      revengeStarterTurn: (onlineRoom && onlineRoom.revengeStarterTurn) || "",
      isLoading: isRoomLoading,
      error: roomError || "",
    };
  }

  function buildPresenterState() {
    const code = (presenterRoom && presenterRoom.roomCode) || activePresenterCode || "";
    const uid = currentUser ? currentUser.uid : "";
    const isHost = Boolean(presenterRoom && uid && presenterRoom.hostUid === uid);
    const myPlayer = presenterPlayers.find((p) => p.uid === uid) || null;
    let myTeam = "";
    if (presenterRoom && uid) {
      if (Array.isArray(presenterRoom.redPlayerUids) && presenterRoom.redPlayerUids.includes(uid)) myTeam = "red";
      else if (Array.isArray(presenterRoom.bluePlayerUids) && presenterRoom.bluePlayerUids.includes(uid)) myTeam = "blue";
      else if (myPlayer && myPlayer.team) myTeam = myPlayer.team;
    }
    const baseUrl = window.location.origin && window.location.origin !== "null"
      ? `${window.location.origin}${window.location.pathname}`
      : "";
    const shareLink = code && baseUrl ? `${baseUrl}?p_room=${code}` : "";

    const curToken = (presenterRoom && presenterRoom.buzzToken) || "";
    const activeSub = isHost && curToken
      ? (presenterSubmissions.find((s) => s.buzzToken === curToken) || null)
      : null;

    return {
      active: Boolean(presenterRoom && presenterRoom.status !== "closed"),
      roomCode: code,
      shareLink,
      deepLink: code ? `letterhive://presenter/${code}` : "",
      myUid: uid,
      isHost,
      myTeam,
      myName: (myPlayer && myPlayer.name) || "",
      myReady: Boolean(myPlayer && myPlayer.ready),
      myFoulUntilMs: (myPlayer && Number(myPlayer.foulUntilMs)) || 0,
      kicked: Boolean((uid && presenterRoom && Array.isArray(presenterRoom.kickedUids) && presenterRoom.kickedUids.includes(uid)) || (myPlayer && myPlayer.kicked)),
      hostUid: (presenterRoom && presenterRoom.hostUid) || "",
      hostName: (presenterRoom && presenterRoom.hostName) || "",
      hostReady: Boolean(presenterRoom && presenterRoom.hostReady),
      status: (presenterRoom && presenterRoom.status) || "",
      presenceMode: (presenterRoom && presenterRoom.presenceMode) || "present",
      foulPenaltyEnabled: presenterRoom ? presenterRoom.foulPenaltyEnabled !== false : true,
      autoOpenBuzzer: presenterRoom ? presenterRoom.autoOpenBuzzer !== false : true,
      allowMidGameJoin: Boolean(presenterRoom && presenterRoom.allowMidGameJoin),
      redName: (presenterRoom && presenterRoom.redName) || "الفريق الأول",
      blueName: (presenterRoom && presenterRoom.blueName) || "الفريق الثاني",
      redColor: (presenterRoom && presenterRoom.redColor) || "purple",
      blueColor: (presenterRoom && presenterRoom.blueColor) || "lilac",
      redTone: (presenterRoom && presenterRoom.redTone) || "classic_low",
      blueTone: (presenterRoom && presenterRoom.blueTone) || "crystal_bell",
      boardSize: (presenterRoom && Number(presenterRoom.boardSize)) || 5,
      difficultyMode: (presenterRoom && typeof presenterRoom.difficultyMode === "string") ? presenterRoom.difficultyMode : "progressive",
      totalRounds: (presenterRoom && Number(presenterRoom.totalRounds)) || 1,
      currentRound: (presenterRoom && Number(presenterRoom.currentRound)) || 1,
      redRoundWins: (presenterRoom && Number(presenterRoom.redRoundWins)) || 0,
      blueRoundWins: (presenterRoom && Number(presenterRoom.blueRoundWins)) || 0,
      turn: (presenterRoom && presenterRoom.turn) || "red",
      boardLetters: (presenterRoom && Array.isArray(presenterRoom.boardLetters)) ? presenterRoom.boardLetters : [],
      boardOwners: (presenterRoom && Array.isArray(presenterRoom.boardOwners)) ? presenterRoom.boardOwners : [],
      selectedR: presenterRoom && typeof presenterRoom.selectedR === "number" ? presenterRoom.selectedR : -1,
      selectedC: presenterRoom && typeof presenterRoom.selectedC === "number" ? presenterRoom.selectedC : -1,
      questionState: (presenterRoom && presenterRoom.questionState) || "pick_cell",
      buzzToken: curToken,
      questionLetter: (presenterRoom && presenterRoom.questionLetter) || "",
      questionType: (presenterRoom && presenterRoom.questionType) || "",
      publicQuestionText: (presenterRoom && presenterRoom.publicQuestionText) || "",
      revealedAnswer: (presenterRoom && presenterRoom.revealedAnswer) || "",
      revealedSubmittedAnswer: (presenterRoom && presenterRoom.revealedSubmittedAnswer) || "",
      revealedSubmittedName: (presenterRoom && presenterRoom.revealedSubmittedName) || "",
      firstBuzzUid: (presenterRoom && presenterRoom.firstBuzzUid) || "",
      firstBuzzName: (presenterRoom && presenterRoom.firstBuzzName) || "",
      firstBuzzTeam: (presenterRoom && presenterRoom.firstBuzzTeam) || "",
      firstBuzzAtMs: (presenterRoom && Number(presenterRoom.firstBuzzAtMs)) || 0,
      buzzOpenedAtMs: (presenterRoom && Number(presenterRoom.buzzOpenedAtMs)) || 0,
      answerDeadlineMs: (presenterRoom && Number(presenterRoom.answerDeadlineMs)) || 0,
      lockedRed: Boolean(presenterRoom && presenterRoom.lockedRed),
      lockedBlue: Boolean(presenterRoom && presenterRoom.lockedBlue),
      redCorrect: (presenterRoom && Number(presenterRoom.redCorrect)) || 0,
      blueCorrect: (presenterRoom && Number(presenterRoom.blueCorrect)) || 0,
      winnerTeam: (presenterRoom && presenterRoom.winnerTeam) || "",
      winningPath: (presenterRoom && Array.isArray(presenterRoom.winningPath)) ? presenterRoom.winningPath : [],
      matchStartedAtMs: (presenterRoom && Number(presenterRoom.matchStartedAtMs)) || 0,
      players: presenterPlayers
        .slice()
        .sort((a, b) => tsToMs(a.joinedAt) - tsToMs(b.joinedAt))
        .map((p) => ({
          uid: p.uid || "",
          name: p.name || "",
          team: p.team || "red",
          connected: Boolean(p.connected),
          foulUntilMs: Number(p.foulUntilMs) || 0,
          kicked: Boolean(p.kicked),
          ready: Boolean(p.ready),
          lastSeenAtMs: tsToMs(p.lastSeenAt),
        })),
      hostPrivate: isHost && presenterHostState ? {
        questionId: presenterHostState.questionId || "",
        questionLetter: presenterHostState.questionLetter || "",
        questionType: presenterHostState.questionType || "",
        questionText: presenterHostState.questionText || "",
        questionAnswer: presenterHostState.questionAnswer || "",
        questionAlts: Array.isArray(presenterHostState.questionAlts) ? presenterHostState.questionAlts : [],
      } : null,
      latestSubmission: activeSub ? {
        uid: activeSub.uid || "",
        playerName: activeSub.playerName || "",
        team: activeSub.team || "red",
        buzzToken: activeSub.buzzToken || "",
        answerText: activeSub.answerText || "",
        submittedAtMs: tsToMs(activeSub.submittedAt),
      } : null,
      isLoading: isPresenterLoading,
      error: presenterError || "",
    };
  }

  function pushAuthState() {
    if (typeof window.onAndroidAuthState === "function") {
      window.onAndroidAuthState(buildAuthState());
    }
  }

  function pushRoomState() {
    if (typeof window.onAndroidRoomState === "function") {
      window.onAndroidRoomState(buildRoomState());
    }
  }

  function pushPresenterState() {
    if (typeof window.onAndroidPresenterState === "function") {
      window.onAndroidPresenterState(buildPresenterState());
    }
  }

  function formatWebAuthError(err) {
    const code = (err && err.code) || "";
    const msg = (err && err.message) || "";
    if (code === "auth/unauthorized-domain") {
      const host = window.location.hostname || "هذا النطاق";
      return `النطاق (${host}) غير مضاف في Authorized domains داخل Firebase Authentication.`;
    }
    if (code === "auth/popup-blocked") {
      return "المتصفح حظر نافذة تسجيل الدخول. اسمح بالنوافذ المنبثقة (Pop-ups) لهذا الموقع ثم أعد المحاولة.";
    }
    if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
      return "تم إغلاق نافذة تسجيل الدخول قبل إتمام الربط. إذا كنت تستخدم متصفحاً داخل تطبيق (مثل واتساب/تيليجرام)، افتح الرابط في Chrome أو Safari.";
    }
    if (code === "auth/network-request-failed") {
      return "تعذّر الاتصال بالإنترنت أثناء تسجيل الدخول.";
    }
    if (code === "auth/operation-not-allowed") {
      return "تسجيل الدخول عبر Google غير مفعّل في Firebase Authentication.";
    }
    if (msg && msg.toLowerCase().includes("referer")) {
      return "مفتاح API مقيد ضد هذا النطاق في Google Cloud Console.";
    }
    return msg ? `تعذّر تسجيل الدخول: ${msg}` : "تعذّر تسجيل الدخول بحساب Google، حاول مجدداً.";
  }

  async function ensureFirebase() {
    if (sdk && auth && db) return true;
    if (window.location.protocol === "file:") {
      throw new Error("يعمل تسجيل الدخول السحابي عند فتح الموقع عبر رابط http/https (مثل GitHub Pages).");
    }
    if (!initPromise) {
      initPromise = (async () => {
        const [appMod, authMod, fsMod] = await Promise.all([
          import(`https://www.gstatic.com/firebasejs/${SDK_VER}/firebase-app.js`),
          import(`https://www.gstatic.com/firebasejs/${SDK_VER}/firebase-auth.js`),
          import(`https://www.gstatic.com/firebasejs/${SDK_VER}/firebase-firestore.js`),
        ]);
        sdk = { ...appMod, ...authMod, ...fsMod };
        app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(FIREBASE_CONFIG);
        auth = authMod.getAuth(app);
        db = fsMod.getFirestore(app, DATABASE_ID);
        provider = new authMod.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: "select_account" });

        let hadPendingRedirect = false;
        try {
          hadPendingRedirect = sessionStorage.getItem("lh_pending_redirect") === "1";
          if (hadPendingRedirect) sessionStorage.removeItem("lh_pending_redirect");
        } catch (_) {}

        try {
          const redirectCred = await authMod.getRedirectResult(auth);
          if (hadPendingRedirect && !redirectCred && !auth.currentUser) {
            authError = "حظر المتصفح جلسة إعادة التوجيه. فعّل النوافذ المنبثقة (Pop-ups) لهذا الموقع ثم اضغط تسجيل الدخول مجدداً.";
            pushAuthState();
          }
        } catch (e) {
          const formatted = formatWebAuthError(e);
          if (formatted) {
            authError = formatted;
            pushAuthState();
          }
        }

        authMod.onAuthStateChanged(auth, async (user) => {
          currentUser = user || null;
          if (unsubProfile) { unsubProfile(); unsubProfile = null; }
          if (unsubHistory) { unsubHistory(); unsubHistory = null; }

          if (!currentUser) {
            userProfile = null;
            matchHistory = [];
            activeRoomCode = "";
            onlineRoom = null;
            isRoomLoading = false;
            roomError = "";
            clearActiveOnlineRoomCode();
            if (unsubRoom) { unsubRoom(); unsubRoom = null; }
            clearPresenterSubscriptions();
            activePresenterCode = "";
            presenterRoom = null;
            presenterPlayers = [];
            presenterHostState = null;
            presenterSubmissions = [];
            isPresenterLoading = false;
            needsPresenterPresenceRestore = false;
            presenterError = "";
            clearActivePresenterRoomCode();
            pushAuthState();
            pushRoomState();
            pushPresenterState();
            return;
          }

          authError = "";
          pushAuthState();

          try {
            await upsertSignedInProfile(currentUser);
          } catch (e) {
            console.warn("upsertSignedInProfile failed", e);
          }

          const userDocRef = sdk.doc(db, "users", currentUser.uid);
          unsubProfile = sdk.onSnapshot(
            userDocRef,
            (snap) => {
              userProfile = snap.exists() ? snap.data() : null;
              pushAuthState();
            },
            (err) => {
              console.warn("Profile listener error", err);
            }
          );

          const matchesQuery = sdk.query(
            sdk.collection(db, "users", currentUser.uid, "matches"),
            sdk.orderBy("createdAt", "desc"),
            sdk.limit(50)
          );
          unsubHistory = sdk.onSnapshot(
            matchesQuery,
            (snap) => {
              matchHistory = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
              pushAuthState();
            },
            (err) => {
              console.warn("History listener error", err);
            }
          );

          const savedOnline = !activeRoomCode ? readActiveOnlineRoomCode() : "";
          const activeInvite = !activeRoomCode ? readStoredInvite() : "";
          pendingInvite = "";
          if (activeInvite && (!savedOnline || activeInvite !== savedOnline)) {
            clearActiveOnlineRoomCode();
            isRoomLoading = false;
            if (typeof window.onAndroidRoomInvite === "function") {
              window.onAndroidRoomInvite(activeInvite);
            }
          } else if (savedOnline && !activeRoomCode) {
            clearStoredInvite();
            activeRoomCode = savedOnline;
            isRoomLoading = true;
            pushRoomState();
            subscribeRoom(savedOnline);
          } else if (!activeRoomCode && isRoomLoading) {
            isRoomLoading = false;
            pushRoomState();
          }

          const savedPresenter = !activePresenterCode ? readActivePresenterRoomCode() : "";
          const activePInvite = !activePresenterCode ? readStoredPresenterInvite() : "";
          pendingPresenterInvite = "";
          if (activePInvite && (!savedPresenter || activePInvite !== savedPresenter)) {
            clearActivePresenterRoomCode();
            isPresenterLoading = false;
            if (typeof window.onAndroidPresenterInvite === "function") {
              window.onAndroidPresenterInvite(activePInvite);
            }
          } else if (savedPresenter && !activePresenterCode) {
            clearStoredPresenterInvite();
            activePresenterCode = savedPresenter;
            isPresenterLoading = true;
            needsPresenterPresenceRestore = true;
            pushPresenterState();
            subscribePresenterRoom(savedPresenter);
          } else if (!activePresenterCode && isPresenterLoading) {
            isPresenterLoading = false;
            pushPresenterState();
          }
        });

        const initialInv = pendingInvite || readStoredInvite();
        const savedOnlineInit = readActiveOnlineRoomCode();
        if (initialInv && (!savedOnlineInit || initialInv !== savedOnlineInit) && typeof window.onAndroidRoomInvite === "function") {
          window.onAndroidRoomInvite(initialInv);
        }
        const initialPInv = pendingPresenterInvite || readStoredPresenterInvite();
        const savedPresenterInit = readActivePresenterRoomCode();
        if (initialPInv && (!savedPresenterInit || initialPInv !== savedPresenterInit) && typeof window.onAndroidPresenterInvite === "function") {
          window.onAndroidPresenterInvite(initialPInv);
        }
        return true;
      })();
    }
    return initPromise;
  }

  async function upsertSignedInProfile(user) {
    const docRef = sdk.doc(db, "users", user.uid);
    const snap = await sdk.getDoc(docRef);
    const safeName = displayNameFor(user).slice(0, 80);
    const safeEmail = user.email && user.email.trim() ? user.email.trim().slice(0, 160) : null;
    const safePhoto = user.photoURL && user.photoURL.trim() ? user.photoURL.trim().slice(0, 500) : null;

    if (!snap.exists()) {
      const payload = {
        userId: user.uid,
        displayName: safeName,
        matchesPlayed: 0,
        createdAt: sdk.serverTimestamp(),
        updatedAt: sdk.serverTimestamp(),
      };
      if (safeEmail) payload.email = safeEmail;
      if (safePhoto) payload.photoUrl = safePhoto;
      await sdk.setDoc(docRef, payload);
    } else {
      const payload = {
        displayName: safeName,
        updatedAt: sdk.serverTimestamp(),
      };
      if (safeEmail) payload.email = safeEmail;
      if (safePhoto) payload.photoUrl = safePhoto;
      await sdk.updateDoc(docRef, payload);
    }
  }

  function subscribeRoom(code) {
    if (unsubRoom) { unsubRoom(); unsubRoom = null; }
    if (!code) {
      onlineRoom = null;
      isRoomLoading = false;
      clearActiveOnlineRoomCode();
      pushRoomState();
      return;
    }
    const roomRef = sdk.doc(db, "rooms", code);
    unsubRoom = sdk.onSnapshot(
      roomRef,
      (snap) => {
        isRoomLoading = false;
        if (!snap.exists()) {
          onlineRoom = null;
          activeRoomCode = "";
          clearActiveOnlineRoomCode();
          if (unsubRoom) { unsubRoom(); unsubRoom = null; }
        } else {
          const data = snap.data();
          const uid = currentUser ? currentUser.uid : "";
          const isMember = !uid || !Array.isArray(data.memberUids) || data.memberUids.includes(uid);
          if (data.status === "finished" || !isMember) {
            onlineRoom = null;
            activeRoomCode = "";
            clearActiveOnlineRoomCode();
            if (unsubRoom) { unsubRoom(); unsubRoom = null; }
          } else {
            onlineRoom = data;
            saveActiveOnlineRoomCode(code);
          }
        }
        pushRoomState();
      },
      (err) => {
        isRoomLoading = false;
        if (err && err.code === "permission-denied") {
          onlineRoom = null;
          activeRoomCode = "";
          clearActiveOnlineRoomCode();
          if (unsubRoom) { unsubRoom(); unsubRoom = null; }
          roomError = "هذه الغرفة لم تعد متاحة";
        } else {
          roomError = (err && err.message) || "تعذّر الاتصال بالغرفة";
        }
        pushRoomState();
      }
    );
  }

  function clearPresenterSubscriptions() {
    if (unsubPresenterRoom) { unsubPresenterRoom(); unsubPresenterRoom = null; }
    if (unsubPresenterPlayers) { unsubPresenterPlayers(); unsubPresenterPlayers = null; }
    if (unsubPresenterHostState) { unsubPresenterHostState(); unsubPresenterHostState = null; }
    if (unsubPresenterSubs) { unsubPresenterSubs(); unsubPresenterSubs = null; }
  }

  function subscribePresenterRoom(code) {
    clearPresenterSubscriptions();
    if (!code) {
      presenterRoom = null;
      presenterPlayers = [];
      presenterHostState = null;
      presenterSubmissions = [];
      isPresenterLoading = false;
      needsPresenterPresenceRestore = false;
      clearActivePresenterRoomCode();
      pushPresenterState();
      return;
    }
    const roomRef = sdk.doc(db, "presenter_rooms", code);
    unsubPresenterRoom = sdk.onSnapshot(
      roomRef,
      (snap) => {
        isPresenterLoading = false;
        if (!snap.exists()) {
          presenterRoom = null;
          activePresenterCode = "";
          needsPresenterPresenceRestore = false;
          clearActivePresenterRoomCode();
          clearPresenterSubscriptions();
          pushPresenterState();
          return;
        }
        const data = snap.data();
        const uid = currentUser ? currentUser.uid : "";
        const amHost = Boolean(uid && data && data.hostUid === uid);
        const amKicked = Boolean(uid && Array.isArray(data.kickedUids) && data.kickedUids.includes(uid));
        const amMember = Boolean(uid && Array.isArray(data.memberUids) && data.memberUids.includes(uid));
        presenterRoom = data;

        if (data.status === "closed" || amKicked || (uid && !amHost && !amMember)) {
          activePresenterCode = "";
          needsPresenterPresenceRestore = false;
          clearActivePresenterRoomCode();
          clearPresenterSubscriptions();
          pushPresenterState();
          return;
        }

        saveActivePresenterRoomCode(code);
        if (!amHost && needsPresenterPresenceRestore && uid) {
          needsPresenterPresenceRestore = false;
          sdk.updateDoc(sdk.doc(db, "presenter_rooms", code, "players", uid), {
            connected: true,
            lastSeenAt: sdk.serverTimestamp(),
          }).catch(() => {});
        }
        if (amHost && !unsubPresenterHostState) {
          unsubPresenterHostState = sdk.onSnapshot(
            sdk.doc(db, "presenter_rooms", code, "private", "host_state"),
            (hs) => {
              presenterHostState = hs.exists() ? hs.data() : null;
              pushPresenterState();
            },
            () => {}
          );
          unsubPresenterSubs = sdk.onSnapshot(
            sdk.collection(db, "presenter_rooms", code, "submissions"),
            (ss) => {
              presenterSubmissions = ss.docs.map((d) => ({ id: d.id, ...d.data() }));
              pushPresenterState();
            },
            () => {}
          );
        }
        pushPresenterState();
      },
      (err) => {
        isPresenterLoading = false;
        needsPresenterPresenceRestore = false;
        if (err && err.code === "permission-denied") {
          presenterError = "هذه الغرفة لم تعد متاحة";
          activePresenterCode = "";
          presenterRoom = null;
          clearActivePresenterRoomCode();
          clearPresenterSubscriptions();
        } else {
          presenterError = (err && err.message) || "تعذّر الاتصال بغرفة المقدّم";
        }
        pushPresenterState();
      }
    );
    unsubPresenterPlayers = sdk.onSnapshot(
      sdk.collection(db, "presenter_rooms", code, "players"),
      (snap) => {
        presenterPlayers = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        pushPresenterState();
      },
      (err) => {
        console.warn("presenter players listener error", err);
      }
    );
  }

  function generateCodeFrom(chars) {
    let out = "";
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      const buf = new Uint32Array(6);
      window.crypto.getRandomValues(buf);
      for (let i = 0; i < 6; i++) {
        out += chars.charAt(buf[i] % chars.length);
      }
      return out;
    }
    for (let i = 0; i < 6; i++) {
      out += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return out;
  }

  function generateCode() {
    return generateCodeFrom(CODE_CHARS);
  }

  function generatePresenterCode() {
    return generateCodeFrom(PRESENTER_CODE_CHARS);
  }

  window.AndroidBridge = {
    isWebBridge: true,

    vibrate(durationMs) {
      try {
        if (navigator.vibrate) {
          navigator.vibrate(Math.max(10, Math.min(400, Number(durationMs) || 30)));
        }
      } catch (_) {}
    },

    setFullscreen(enabled) {
      try {
        if (enabled && document.documentElement.requestFullscreen && !document.fullscreenElement) {
          document.documentElement.requestFullscreen().catch(() => {});
        } else if (!enabled && document.exitFullscreen && document.fullscreenElement) {
          document.exitFullscreen().catch(() => {});
        }
      } catch (_) {}
    },

    setTheme() {},

    requestGoogleSignIn() {
      const savedInv = pendingInvite || readStoredInvite();
      if (savedInv) saveStoredInvite(savedInv);

      if (sdk && auth && provider) {
        // Call signInWithPopup synchronously inside the user's click event so browsers don't block the popup
        let popupPromise;
        try {
          popupPromise = sdk.signInWithPopup(auth, provider);
        } catch (syncErr) {
          authError = formatWebAuthError(syncErr);
          isAuthLoading = false;
          pushAuthState();
          return;
        }
        isAuthLoading = true;
        authError = "";
        pushAuthState();
        popupPromise
          .then((cred) => {
            if (cred && cred.user) {
              currentUser = cred.user;
              authError = "";
            }
          })
          .catch(async (popupErr) => {
            if (popupErr && popupErr.code === "auth/popup-blocked") {
              try {
                try {
                  sessionStorage.setItem("lh_pending_redirect", "1");
                  if (savedInv) saveStoredInvite(savedInv);
                } catch (_) {}
                await sdk.signInWithRedirect(auth, provider);
                return;
              } catch (redirErr) {
                authError = formatWebAuthError(redirErr);
              }
            } else {
              const msg = formatWebAuthError(popupErr);
              if (msg) authError = msg;
            }
          })
          .finally(() => {
            isAuthLoading = false;
            pushAuthState();
          });
        return;
      }

      isAuthLoading = true;
      authError = "";
      pushAuthState();
      ensureFirebase()
        .then(() => {
          isAuthLoading = false;
          authError = "تم تجهيز الاتصال السحابي — اضغط «متابعة بحساب Google» مرة أخرى الآن.";
          pushAuthState();
        })
        .catch((err) => {
          isAuthLoading = false;
          authError = formatWebAuthError(err);
          pushAuthState();
        });
    },

    async requestSignOut() {
      isAuthLoading = true;
      authError = "";
      pushAuthState();
      try {
        await ensureFirebase();
        await sdk.signOut(auth);
      } catch (err) {
        authError = (err && err.message) || "تعذّر تسجيل الخروج";
      } finally {
        isAuthLoading = false;
        pushAuthState();
      }
    },

    async requestDeleteAccount() {
      isAuthLoading = true;
      authError = "";
      pushAuthState();
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user) throw new Error("لا يوجد حساب مسجّل حالياً");
        if (activeRoomCode) {
          await window.AndroidBridge.leaveOnlineRoom();
        }
        const matchesRef = sdk.collection(db, "users", user.uid, "matches");
        const snap = await sdk.getDocs(sdk.query(matchesRef, sdk.limit(450)));
        if (!snap.empty) {
          const batch = sdk.writeBatch(db);
          snap.docs.forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
        try {
          await sdk.deleteDoc(sdk.doc(db, "users", user.uid));
        } catch (_) {}
        try {
          await sdk.deleteUser(user);
        } catch (delErr) {
          if (delErr && delErr.code === "auth/requires-recent-login") {
            await sdk.reauthenticateWithPopup(user, provider);
            await sdk.deleteUser(user);
          } else {
            throw delErr;
          }
        }
        activeRoomCode = "";
        onlineRoom = null;
        roomError = "";
        clearActiveOnlineRoomCode();
        userProfile = null;
        matchHistory = [];
        if (typeof window.onAndroidAccountDeleted === "function") {
          window.onAndroidAccountDeleted();
        }
      } catch (err) {
        authError = formatWebAuthError(err) || (err && err.message) || "تعذّر حذف الحساب حالياً";
      } finally {
        isAuthLoading = false;
        pushAuthState();
      }
    },

    getAuthStateJson() {
      return JSON.stringify(buildAuthState());
    },

    async recordMatchStarted() {
      try {
        await ensureFirebase();
        if (!auth.currentUser) return;
        const userRef = sdk.doc(db, "users", auth.currentUser.uid);
        await sdk.updateDoc(userRef, {
          matchesPlayed: sdk.increment(1),
          updatedAt: sdk.serverTimestamp(),
        });
      } catch (err) {
        console.warn("recordMatchStarted failed", err);
      }
    },

    async recordMatchResult(winnerTeam, winnerName, redName, blueName, boardSize, durationSeconds, redCorrect, blueCorrect) {
      try {
        await ensureFirebase();
        if (!auth.currentUser) return;
        const safeTeam = winnerTeam === "blue" ? "blue" : "red";
        const safeRed = String(redName || "").trim().slice(0, 60) || "الفريق الأول";
        const safeBlue = String(blueName || "").trim().slice(0, 60) || "الفريق الثاني";
        const safeWinner = String(winnerName || "").trim().slice(0, 60) || (safeTeam === "red" ? safeRed : safeBlue);
        const colRef = sdk.collection(db, "users", auth.currentUser.uid, "matches");
        await sdk.addDoc(colRef, {
          userId: auth.currentUser.uid,
          winnerTeam: safeTeam,
          winnerName: safeWinner,
          redName: safeRed,
          blueName: safeBlue,
          boardSize: Math.min(7, Math.max(3, Number(boardSize) || 5)),
          durationSeconds: Math.min(86400, Math.max(0, Math.round(Number(durationSeconds) || 0))),
          redCorrect: Math.min(200, Math.max(0, Math.round(Number(redCorrect) || 0))),
          blueCorrect: Math.min(200, Math.max(0, Math.round(Number(blueCorrect) || 0))),
          createdAt: sdk.serverTimestamp(),
        });
      } catch (err) {
        console.warn("recordMatchResult failed", err);
      }
    },

    async deleteMatchRecord(matchId) {
      try {
        await ensureFirebase();
        if (!auth.currentUser || !matchId) return;
        await sdk.deleteDoc(sdk.doc(db, "users", auth.currentUser.uid, "matches", String(matchId).trim()));
      } catch (err) {
        console.warn("deleteMatchRecord failed", err);
      }
    },

    async createOnlineRoom(redColor, blueColor, redTone, blueTone, boardSize, totalRounds, difficultyMode, playerName = "") {
      isRoomLoading = true;
      roomError = "";
      pushRoomState();
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user) throw new Error("سجّل الدخول بحساب Google أولاً لإنشاء غرفة أونلاين");
        const cleanPlayerName = String(playerName || "").trim().slice(0, 24);
        const hostName = cleanPlayerName || displayNameFor(user);
        let chosenCode = "";
        for (let i = 0; i < 5; i++) {
          const candidate = generateCode();
          const snap = await sdk.getDoc(sdk.doc(db, "rooms", candidate));
          if (!snap.exists()) {
            chosenCode = candidate;
            break;
          }
        }
        if (!chosenCode) throw new Error("تعذّر توليد رمز غرفة فريد، حاول مجدداً");

        const validDiffs = new Set(["1", "2", "3", "progressive"]);
        const payload = {
          roomCode: chosenCode,
          hostUid: user.uid,
          hostName,
          memberUids: [user.uid],
          status: "waiting",
          hostReady: false,
          guestReady: false,
          redName: hostName,
          blueName: "بانتظار اللاعب الثاني",
          redColor: VALID_COLORS.has(redColor) ? redColor : "purple",
          blueColor: VALID_COLORS.has(blueColor) ? blueColor : "lilac",
          redTone: VALID_TONES.has(redTone) ? redTone : "classic_low",
          blueTone: VALID_TONES.has(blueTone) ? blueTone : "crystal_bell",
          boardSize: Math.min(7, Math.max(3, Number(boardSize) || 5)),
          difficultyMode: validDiffs.has(difficultyMode) ? difficultyMode : "progressive",
          totalRounds: Math.min(5, Math.max(1, Number(totalRounds) || 1)),
          currentRound: 1,
          redRoundWins: 0,
          blueRoundWins: 0,
          gamePhase: "pick_cell",
          turn: "red",
          boardLetters: [],
          boardOwners: [],
          selectedR: -1,
          selectedC: -1,
          questionId: "",
          questionLetter: "",
          questionType: "",
          questionText: "",
          questionAnswer: "",
          buzzWinner: "",
          buzzOpenedAtMs: 0,
          lockedRed: false,
          lockedBlue: false,
          redSkips: 2,
          blueSkips: 2,
          redCorrect: 0,
          blueCorrect: 0,
          answerRevealed: false,
          winnerTeam: "",
          winningPath: [],
          matchStartedAtMs: 0,
          questionStartedAtMs: 0,
          skipRequestStatus: "",
          skipRequestBy: "",
          quickMsgId: "",
          quickMsgKey: "",
          quickMsgSender: "",
          quickMsgText: "",
          submittedAnswer: "",
          revengeRequestStatus: "",
          revengeRequestBy: "",
          revengeRequestFromName: "",
          revengeStarterTurn: "",
          createdAt: sdk.serverTimestamp(),
          updatedAt: sdk.serverTimestamp(),
        };
        await sdk.setDoc(sdk.doc(db, "rooms", chosenCode), payload);
        activeRoomCode = chosenCode;
        saveActiveOnlineRoomCode(chosenCode);
        subscribeRoom(chosenCode);
      } catch (err) {
        roomError = (err && err.message) || "تعذّر إنشاء الغرفة";
      } finally {
        isRoomLoading = false;
        pushRoomState();
      }
    },

    createOnlineRoomWithName(redColor, blueColor, redTone, blueTone, boardSize, totalRounds, difficultyMode, playerName) {
      return this.createOnlineRoom(redColor, blueColor, redTone, blueTone, boardSize, totalRounds, difficultyMode, playerName);
    },

    async joinOnlineRoom(codeOrLink, playerName = "") {
      isRoomLoading = true;
      roomError = "";
      pushRoomState();
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user) throw new Error("سجّل الدخول بحساب Google أولاً للانضمام للغرفة");
        const code = extractRoomCode(codeOrLink);
        if (!code) throw new Error("أدخل رمز غرفة صحيح مكوّن من 6 أحرف أو أرقام");
        pendingInvite = "";
        clearStoredInvite();
        const roomRef = sdk.doc(db, "rooms", code);
        let snap;
        try {
          snap = await sdk.getDoc(roomRef);
        } catch (getErr) {
          if (getErr && getErr.code === "permission-denied") {
            throw new Error("هذه الغرفة لم تعد متاحة");
          }
          throw getErr;
        }
        if (!snap.exists()) throw new Error("هذه الغرفة لم تعد متاحة");
        const existing = snap.data();
        if (Array.isArray(existing.memberUids) && existing.memberUids.includes(user.uid)) {
          activeRoomCode = code;
          saveActiveOnlineRoomCode(code);
          subscribeRoom(code);
          return;
        }
        if (existing.status !== "waiting" || existing.guestUid != null) {
          throw new Error("هذه الغرفة لم تعد متاحة");
        }
        const cleanGuestName = String(playerName || "").trim().slice(0, 24);
        const guestName = cleanGuestName || displayNameFor(user);
        await sdk.updateDoc(roomRef, {
          guestUid: user.uid,
          guestName,
          memberUids: [existing.hostUid, user.uid],
          status: "ready",
          blueName: guestName,
          updatedAt: sdk.serverTimestamp(),
        });
        activeRoomCode = code;
        saveActiveOnlineRoomCode(code);
        subscribeRoom(code);
      } catch (err) {
        roomError =
          err && err.code === "permission-denied"
            ? "هذه الغرفة لم تعد متاحة"
            : ((err && err.message) || "تعذّر الانضمام للغرفة");
      } finally {
        isRoomLoading = false;
        pushRoomState();
      }
    },

    joinOnlineRoomWithName(codeOrLink, playerName) {
      return this.joinOnlineRoom(codeOrLink, playerName);
    },

    async leaveOnlineRoom() {
      const code = activeRoomCode || readActiveOnlineRoomCode();
      activeRoomCode = "";
      onlineRoom = null;
      isRoomLoading = false;
      roomError = "";
      clearActiveOnlineRoomCode();
      if (unsubRoom) { unsubRoom(); unsubRoom = null; }
      pushRoomState();
      if (!code) return;
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user) return;
        const roomRef = sdk.doc(db, "rooms", code);
        const snap = await sdk.getDoc(roomRef);
        if (!snap.exists()) return;
        const room = snap.data();
        if (room.hostUid === user.uid && room.status === "waiting") {
          await sdk.deleteDoc(roomRef);
        } else if (Array.isArray(room.memberUids) && room.memberUids.includes(user.uid) && room.status !== "finished") {
          await sdk.updateDoc(roomRef, {
            status: "finished",
            updatedAt: sdk.serverTimestamp(),
          });
        }
      } catch (err) {
        console.warn("leaveOnlineRoom failed", err);
      }
    },

    async syncOnlineRoomJson(updatesJson) {
      const code = activeRoomCode;
      if (!code) return;
      try {
        await ensureFirebase();
        if (!auth.currentUser) return;
        const json = JSON.parse(updatesJson);
        const payload = {};

        const takeStr = (k, maxLen) =>
          typeof json[k] === "string" ? json[k].slice(0, maxLen) : null;
        const takeArr = (k, maxItems) =>
          Array.isArray(json[k]) ? json[k].slice(0, maxItems).map((v) => String(v || "")) : null;

        const st = takeStr("status", 20);
        if (st && VALID_STATUSES.has(st)) payload.status = st;
        if ("hostReady" in json) payload.hostReady = Boolean(json.hostReady);
        if ("guestReady" in json) payload.guestReady = Boolean(json.guestReady);
        const rn = takeStr("redName", 60);
        if (rn && rn.trim()) payload.redName = rn.trim();
        const bn = takeStr("blueName", 60);
        if (bn && bn.trim()) payload.blueName = bn.trim();
        const rc = takeStr("redColor", 20);
        if (rc && VALID_COLORS.has(rc)) payload.redColor = rc;
        const bc = takeStr("blueColor", 20);
        if (bc && VALID_COLORS.has(bc)) payload.blueColor = bc;
        const rt = takeStr("redTone", 30);
        if (rt && VALID_TONES.has(rt)) payload.redTone = rt;
        const bt = takeStr("blueTone", 30);
        if (bt && VALID_TONES.has(bt)) payload.blueTone = bt;

        if ("boardSize" in json) payload.boardSize = Math.min(7, Math.max(3, Number(json.boardSize) || 5));
        const dm = takeStr("difficultyMode", 20);
        if (dm && ["1", "2", "3", "progressive"].includes(dm)) payload.difficultyMode = dm;
        if ("totalRounds" in json) payload.totalRounds = Math.min(5, Math.max(1, Number(json.totalRounds) || 1));
        if ("currentRound" in json) payload.currentRound = Math.min(5, Math.max(1, Number(json.currentRound) || 1));
        if ("redRoundWins" in json) payload.redRoundWins = Math.min(5, Math.max(0, Number(json.redRoundWins) || 0));
        if ("blueRoundWins" in json) payload.blueRoundWins = Math.min(5, Math.max(0, Number(json.blueRoundWins) || 0));

        const gp = takeStr("gamePhase", 20);
        if (gp && VALID_PHASES.has(gp)) payload.gamePhase = gp;
        const tn = takeStr("turn", 10);
        if (tn === "red" || tn === "blue") payload.turn = tn;

        const bl = takeArr("boardLetters", 49);
        if (bl) {
          payload.boardLetters = bl.map((v) => v.replace(/[<>"'&]/g, "").trim().slice(0, 4) || "أ");
        }
        const bo = takeArr("boardOwners", 49);
        if (bo) {
          payload.boardOwners = bo.map((v) => (v === "red" || v === "blue" ? v : ""));
        }
        if ("selectedR" in json) payload.selectedR = Math.min(6, Math.max(-1, Number(json.selectedR)));
        if ("selectedC" in json) payload.selectedC = Math.min(6, Math.max(-1, Number(json.selectedC)));

        ["questionId", "questionLetter", "questionType", "questionText", "questionAnswer", "submittedAnswer"].forEach((k) => {
          const maxL = k === "questionText" ? 400 : (k === "questionAnswer" || k === "submittedAnswer") ? 160 : k === "questionId" ? 80 : k === "questionType" ? 40 : 8;
          const v = takeStr(k, maxL);
          if (v !== null) payload[k] = v;
        });

        const bw = takeStr("buzzWinner", 10);
        if (bw === "" || bw === "red" || bw === "blue") payload.buzzWinner = bw;
        if ("buzzOpenedAtMs" in json) payload.buzzOpenedAtMs = Math.max(0, Number(json.buzzOpenedAtMs) || 0);
        if ("lockedRed" in json) payload.lockedRed = Boolean(json.lockedRed);
        if ("lockedBlue" in json) payload.lockedBlue = Boolean(json.lockedBlue);
        if ("redSkips" in json) payload.redSkips = Math.min(2, Math.max(0, Number(json.redSkips) || 0));
        if ("blueSkips" in json) payload.blueSkips = Math.min(2, Math.max(0, Number(json.blueSkips) || 0));
        if ("redCorrect" in json) payload.redCorrect = Math.min(200, Math.max(0, Number(json.redCorrect) || 0));
        if ("blueCorrect" in json) payload.blueCorrect = Math.min(200, Math.max(0, Number(json.blueCorrect) || 0));
        if ("answerRevealed" in json) payload.answerRevealed = Boolean(json.answerRevealed);

        const wt = takeStr("winnerTeam", 10);
        if (wt === "" || wt === "red" || wt === "blue") payload.winnerTeam = wt;
        const wp = takeArr("winningPath", 49);
        if (wp) payload.winningPath = wp.filter((v) => /^\d{1,2},\d{1,2}$/.test(v));
        if ("matchStartedAtMs" in json) payload.matchStartedAtMs = Math.max(0, Number(json.matchStartedAtMs) || 0);
        if ("questionStartedAtMs" in json) payload.questionStartedAtMs = Math.max(0, Number(json.questionStartedAtMs) || 0);
        const srs = takeStr("skipRequestStatus", 16);
        if (srs !== null && VALID_SKIP_STATUSES.has(srs)) payload.skipRequestStatus = srs;
        const srb = takeStr("skipRequestBy", 10);
        if (srb === "" || srb === "red" || srb === "blue") payload.skipRequestBy = srb;

        const qid = takeStr("quickMsgId", 40);
        if (qid !== null) payload.quickMsgId = qid;
        const qkey = takeStr("quickMsgKey", 32);
        if (qkey !== null && VALID_QUICK_MSG_KEYS.has(qkey)) payload.quickMsgKey = qkey;
        const qsender = takeStr("quickMsgSender", 10);
        if (qsender === "" || qsender === "red" || qsender === "blue") payload.quickMsgSender = qsender;
        const qtext = takeStr("quickMsgText", 60);
        if (qtext !== null) payload.quickMsgText = qtext;

        const rrs = takeStr("revengeRequestStatus", 16);
        if (rrs !== null && VALID_SKIP_STATUSES.has(rrs)) payload.revengeRequestStatus = rrs;
        const rrb = takeStr("revengeRequestBy", 10);
        if (rrb === "" || rrb === "red" || rrb === "blue") payload.revengeRequestBy = rrb;
        const rrn = takeStr("revengeRequestFromName", 60);
        if (rrn !== null) payload.revengeRequestFromName = rrn;
        const rst = takeStr("revengeStarterTurn", 10);
        if (rst === "" || rst === "red" || rst === "blue") payload.revengeStarterTurn = rst;

        if (Object.keys(payload).length === 0) return;
        payload.updatedAt = sdk.serverTimestamp();
        await sdk.updateDoc(sdk.doc(db, "rooms", code), payload);
      } catch (err) {
        roomError = (err && err.message) || "تعذّر مزامنة الغرفة";
        pushRoomState();
      }
    },

    getRoomStateJson() {
      return JSON.stringify(buildRoomState());
    },

    consumePendingRoomInvite() {
      const inv = pendingInvite || readStoredInvite();
      pendingInvite = "";
      return inv;
    },

    shareRoomInvite(roomCode, shareLink) {
      const text = `تعال نلعب خلية الحروف أونلاين!\nرمز الغرفة: ${roomCode}\nرابط الانضمام: ${shareLink}`;
      if (navigator.share) {
        navigator.share({
          title: `دعوة لمباراة خلية الحروف (${roomCode})`,
          text,
          url: shareLink || undefined,
        }).catch(() => {});
      } else if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(() => {});
      }
    },

    shareText(title, text) {
      if (navigator.share) {
        return navigator.share({
          title: title || "خلية الحروف",
          text: String(text || ""),
        }).catch(() => {});
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(String(text || "")).catch(() => {});
      }
    },

    copyToClipboard(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(() => {});
      }
    },

    async submitQuestionReport(questionId, questionLetter, questionText, reason, note) {
      const dispatchResult = (ok, error = "") => {
        if (typeof window.onAndroidQuestionReportResult === "function") {
          window.onAndroidQuestionReportResult({ ok, error });
        }
      };
      try {
        let qIdArg = questionId;
        let qLetterArg = questionLetter;
        let qTextArg = questionText;
        let reasonArg = reason;
        let noteArg = note;
        if (typeof qIdArg === "string" && qIdArg.trim().startsWith("{") && qLetterArg === undefined) {
          try {
            const parsed = JSON.parse(qIdArg);
            qIdArg = parsed.questionId;
            qLetterArg = parsed.questionLetter;
            qTextArg = parsed.questionText;
            reasonArg = parsed.reason;
            noteArg = parsed.note;
          } catch (_) {}
        } else if (qIdArg && typeof qIdArg === "object") {
          qLetterArg = qIdArg.questionLetter;
          qTextArg = qIdArg.questionText;
          reasonArg = qIdArg.reason;
          noteArg = qIdArg.note;
          qIdArg = qIdArg.questionId;
        }

        const now = Date.now();
        const ONE_HOUR = 3600 * 1000;
        let timestamps = [];
        try {
          timestamps = JSON.parse(localStorage.getItem("lh_report_timestamps") || "[]")
            .map(Number)
            .filter((ts) => Number.isFinite(ts) && ts > 0 && now - ts < ONE_HOUR);
        } catch (_) { timestamps = []; }
        if (timestamps.length >= 10) {
          dispatchResult(false, "وصلت للحد الأقصى للبلاغات (10 في الساعة). حاول لاحقاً.");
          return;
        }

        await ensureFirebase();
        const REASON_LABELS = {
          wrong_answer: "الإجابة خاطئة",
          ambiguous: "السؤال غامض",
          duplicate: "السؤال مكرر",
          inappropriate: "غير مناسب",
          other: "سبب آخر",
        };
        const safeReason = Object.prototype.hasOwnProperty.call(REASON_LABELS, reasonArg) ? reasonArg : "other";
        let deviceId = "";
        try {
          deviceId = localStorage.getItem("lh_report_device_id") || "";
          if (deviceId.length < 8) {
            deviceId = `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
            localStorage.setItem("lh_report_device_id", deviceId);
          }
        } catch (_) {
          deviceId = `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
        }
        const reportId = `rep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
        const payload = {
          questionId: String(qIdArg || "q_unknown").trim().slice(0, 80) || "q_unknown",
          questionLetter: String(qLetterArg || "؟").trim().slice(0, 8) || "؟",
          questionText: String(qTextArg || "سؤال غير محدد").trim().slice(0, 500) || "سؤال غير محدد",
          reason: safeReason,
          reasonLabel: REASON_LABELS[safeReason],
          note: String(noteArg || "").trim().slice(0, 300),
          deviceId: deviceId.slice(0, 80),
          reporterUid: currentUser ? currentUser.uid : "",
          reviewed: false,
          createdAt: sdk.serverTimestamp(),
        };
        await sdk.setDoc(sdk.doc(db, "question_reports", reportId), payload);
        timestamps.push(now);
        try { localStorage.setItem("lh_report_timestamps", JSON.stringify(timestamps)); } catch (_) {}
        dispatchResult(true, "");
      } catch (err) {
        dispatchResult(false, (err && err.message) || "تعذّر إرسال البلاغ حالياً");
      }
    },

    async submitFeedback(type, text, contact) {
      const dispatchResult = (ok, error = "") => {
        if (typeof window.onAndroidFeedbackResult === "function") {
          window.onAndroidFeedbackResult({ ok, error });
        }
      };
      try {
        const VALID_TYPES = new Set(["complaint", "suggestion", "bug"]);
        const safeType = VALID_TYPES.has(String(type || "").trim()) ? String(type).trim() : "";
        if (!safeType) {
          dispatchResult(false, "اختر نوع الرسالة أولاً");
          return;
        }
        const safeText = String(text || "").trim();
        if (safeText.length < 3 || safeText.length > 500) {
          dispatchResult(false, "يجب أن يكون النص من 3 إلى 500 حرف");
          return;
        }
        const safeContact = String(contact || "").trim().slice(0, 120);

        const now = Date.now();
        const ONE_HOUR = 3600 * 1000;
        let timestamps = [];
        try {
          timestamps = JSON.parse(localStorage.getItem("lh_feedback_timestamps") || "[]")
            .map(Number)
            .filter((ts) => Number.isFinite(ts) && ts > 0 && now - ts < ONE_HOUR);
        } catch (_) { timestamps = []; }
        if (timestamps.length >= 5) {
          dispatchResult(false, "وصلت للحد الأقصى للرسائل (5 في الساعة). حاول لاحقاً.");
          return;
        }

        await ensureFirebase();
        let deviceId = "";
        try {
          deviceId = localStorage.getItem("lh_report_device_id") || "";
          if (deviceId.length < 8) {
            deviceId = `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
            localStorage.setItem("lh_report_device_id", deviceId);
          }
        } catch (_) {
          deviceId = `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
        }
        const feedbackId = `fb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
        const payload = {
          type: safeType,
          text: safeText,
          deviceId: deviceId.slice(0, 80),
          status: "new",
          createdAt: sdk.serverTimestamp(),
        };
        if (safeContact) {
          payload.contact = safeContact;
        }
        await sdk.setDoc(sdk.doc(db, "feedback", feedbackId), payload);
        timestamps.push(now);
        try { localStorage.setItem("lh_feedback_timestamps", JSON.stringify(timestamps)); } catch (_) {}
        dispatchResult(true, "");
      } catch (err) {
        dispatchResult(false, (err && err.message) || "تعذّر إرسال الرسالة حالياً");
      }
    },

    async logClientError(type, message, page) {
      try {
        const now = Date.now();
        const ONE_HOUR = 3600 * 1000;
        let timestamps = [];
        try {
          timestamps = JSON.parse(localStorage.getItem("lh_client_error_timestamps") || "[]")
            .map(Number)
            .filter((ts) => Number.isFinite(ts) && ts > 0 && now - ts < ONE_HOUR);
        } catch (_) { timestamps = []; }
        if (timestamps.length >= 15) return;

        await ensureFirebase();
        let deviceId = "";
        try {
          deviceId = localStorage.getItem("lh_report_device_id") || "";
          if (deviceId.length < 8) {
            deviceId = `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
            localStorage.setItem("lh_report_device_id", deviceId);
          }
        } catch (_) {
          deviceId = `web_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
        }

        const safeType = (String(type || "js_error").trim() || "js_error").slice(0, 60);
        const scrubbedMsg = (
          String(message || "Unknown error")
            .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[email]")
            .replace(/[?#][^\s)]+/g, "")
            .trim() || "Unknown error"
        ).slice(0, 300);
        const safePage = (String(page || "unknown").trim() || "unknown").slice(0, 60);
        const errorId = `err_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

        await sdk.setDoc(sdk.doc(db, "client_errors", errorId), {
          type: safeType,
          message: scrubbedMsg,
          page: safePage,
          deviceId: deviceId.slice(0, 80),
          createdAt: sdk.serverTimestamp(),
        });
        timestamps.push(now);
        try { localStorage.setItem("lh_client_error_timestamps", JSON.stringify(timestamps)); } catch (_) {}
      } catch (_) {}
    },

    async deletePresenterSubcollections(code) {
      try {
        await sdk.deleteDoc(sdk.doc(db, "presenter_rooms", code, "private", "host_state"));
      } catch (_) {}
      for (const subName of ["players", "submissions"]) {
        try {
          const snap = await sdk.getDocs(sdk.collection(db, "presenter_rooms", code, subName));
          if (snap.empty) continue;
          const docs = snap.docs;
          for (let i = 0; i < docs.length; i += 400) {
            const batch = sdk.writeBatch(db);
            docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
            await batch.commit();
          }
        } catch (_) {}
      }
    },

    async createPresenterRoom(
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
      autoOpenBuzzer
    ) {
      isPresenterLoading = true;
      presenterError = "";
      pushPresenterState();
      try {
        const user = await AuthGateway.ensureHostSession();
        if (!user || user.isAnonymous) {
          throw new Error("يتطلب إنشاء غرفة المقدّم تسجيل الدخول بحساب Google");
        }
        const hostedCol = sdk.collection(db, "users", user.uid, "hosted_presenter_rooms");
        const hostedSnap = await sdk.getDocs(hostedCol);
        const nowMs = Date.now();
        let activeCount = 0;
        for (const hDoc of hostedSnap.docs) {
          const code = hDoc.id;
          const rRef = sdk.doc(db, "presenter_rooms", code);
          let rSnap = null;
          try { rSnap = await sdk.getDoc(rRef); } catch (_) {}
          const rData = rSnap && rSnap.exists() ? rSnap.data() : null;
          const updMs = tsToMs((rData && rData.updatedAt) || (hDoc.data() && hDoc.data().createdAt));
          const stale = !rSnap || !rSnap.exists() || !rData || rData.status === "closed" || (updMs > 0 && nowMs - updMs > STALE_PRESENTER_AGE_MS);
          if (stale) {
            if (rSnap && rSnap.exists() && rData && rData.hostUid === user.uid) {
              await this.deletePresenterSubcollections(code);
              try { await sdk.deleteDoc(rRef); } catch (_) {}
            }
            try { await sdk.deleteDoc(hDoc.ref); } catch (_) {}
          } else {
            activeCount++;
          }
        }
        if (activeCount >= MAX_OPEN_PRESENTER_ROOMS) {
          throw new Error(`لديك ${MAX_OPEN_PRESENTER_ROOMS} غرف مقدّم مفتوحة حالياً. أغلق إحداها قبل إنشاء غرفة جديدة.`);
        }

        let chosenCode = "";
        for (let i = 0; i < 6; i++) {
          const cand = generatePresenterCode();
          let existingSnap = null;
          try {
            existingSnap = await sdk.getDoc(sdk.doc(db, "presenter_rooms", cand));
          } catch (getErr) {
            if (getErr && getErr.code === "permission-denied") continue;
            throw getErr;
          }
          if (existingSnap && !existingSnap.exists()) {
            chosenCode = cand;
            break;
          }
        }
        if (!chosenCode) throw new Error("تعذّر توليد رمز غرفة فريد، حاول مجدداً");

        const validDiffs = new Set(["1", "2", "3", "progressive"]);
        const safeBoardSize = [3, 4, 5, 7].includes(Number(boardSize)) ? Number(boardSize) : 5;
        const payload = {
          roomCode: chosenCode,
          hostUid: user.uid,
          hostName: displayNameFor(user),
          status: "lobby",
          presenceMode: presenceMode === "absent" ? "absent" : "present",
          foulPenaltyEnabled: Boolean(foulPenaltyEnabled),
          autoOpenBuzzer: Boolean(autoOpenBuzzer),
          allowMidGameJoin: false,
          memberUids: [user.uid],
          redPlayerUids: [],
          bluePlayerUids: [],
          playerNames: [],
          kickedUids: [],
          redName: String(redName || "").trim().slice(0, 60) || "الفريق الأول",
          blueName: String(blueName || "").trim().slice(0, 60) || "الفريق الثاني",
          redColor: VALID_COLORS.has(redColor) ? redColor : "purple",
          blueColor: VALID_COLORS.has(blueColor) ? blueColor : "lilac",
          redTone: VALID_TONES.has(redTone) ? redTone : "classic_low",
          blueTone: VALID_TONES.has(blueTone) ? blueTone : "crystal_bell",
          boardSize: safeBoardSize,
          difficultyMode: validDiffs.has(String(difficultyMode)) ? String(difficultyMode) : "progressive",
          totalRounds: Math.min(5, Math.max(1, Number(totalRounds) || 1)),
          currentRound: 1,
          redRoundWins: 0,
          blueRoundWins: 0,
          turn: "red",
          boardLetters: [],
          boardOwners: [],
          selectedR: -1,
          selectedC: -1,
          questionState: "pick_cell",
          buzzToken: "",
          questionLetter: "",
          questionType: "",
          publicQuestionText: "",
          revealedAnswer: "",
          revealedSubmittedAnswer: "",
          revealedSubmittedName: "",
          firstBuzzUid: "",
          firstBuzzName: "",
          firstBuzzTeam: "",
          firstBuzzAtMs: 0,
          buzzOpenedAtMs: 0,
          answerDeadlineMs: 0,
          lockedRed: false,
          lockedBlue: false,
          redCorrect: 0,
          blueCorrect: 0,
          winnerTeam: "",
          winningPath: [],
          matchStartedAtMs: 0,
          hostReady: false,
          createdAt: sdk.serverTimestamp(),
          updatedAt: sdk.serverTimestamp(),
          expireAt: sdk.Timestamp.fromMillis(Date.now() + PRESENTER_TTL_MS),
        };
        const batch = sdk.writeBatch(db);
        batch.set(sdk.doc(db, "presenter_rooms", chosenCode), payload);
        batch.set(sdk.doc(db, "users", user.uid, "hosted_presenter_rooms", chosenCode), {
          roomCode: chosenCode,
          createdAt: sdk.serverTimestamp(),
        });
        await batch.commit();
        activePresenterCode = chosenCode;
        saveActivePresenterRoomCode(chosenCode);
        subscribePresenterRoom(chosenCode);
      } catch (err) {
        presenterError = (err && err.message) || "تعذّر إنشاء غرفة المقدّم";
      } finally {
        isPresenterLoading = false;
        pushPresenterState();
      }
    },

    async joinPresenterRoom(codeOrLink, nickname, preferredTeam = "auto") {
      isPresenterLoading = true;
      presenterError = "";
      pushPresenterState();
      try {
        const code = extractPresenterCode(codeOrLink);
        if (!code) throw new Error("أدخل رمز غرفة صحيح مكوّن من 6 أحرف");
        saveStoredPresenterInvite(code);
        const user = await AuthGateway.ensurePresenterPlayerSession();
        if (!user) return;
        pendingPresenterInvite = "";
        clearStoredPresenterInvite();

        const cleanName = String(nickname || "").trim().replace(/\s+/g, " ");
        const roomRef = sdk.doc(db, "presenter_rooms", code);
        for (let attempt = 0; attempt < 2; attempt++) {
          let snap;
          try {
            snap = await sdk.getDoc(roomRef);
          } catch (getErr) {
            if (getErr && getErr.code === "permission-denied") throw new Error("هذه الغرفة لم تعد متاحة");
            throw getErr;
          }
          if (!snap.exists()) throw new Error("هذه الغرفة لم تعد متاحة");
          const room = snap.data();
          if (room.status === "closed") throw new Error("هذه الغرفة لم تعد متاحة");
          if (Array.isArray(room.kickedUids) && room.kickedUids.includes(user.uid)) {
            throw new Error("تم استبعادك من هذه الغرفة");
          }
          if (Array.isArray(room.memberUids) && room.memberUids.includes(user.uid)) {
            if (room.hostUid !== user.uid) {
              const pRef = sdk.doc(db, "presenter_rooms", code, "players", user.uid);
              try {
                const pSnap = await sdk.getDoc(pRef);
                if (pSnap.exists()) {
                  await sdk.updateDoc(pRef, {
                    connected: true,
                    lastSeenAt: sdk.serverTimestamp(),
                  });
                } else {
                  const idxRed = Array.isArray(room.redPlayerUids) ? room.redPlayerUids.indexOf(user.uid) : -1;
                  const idxBlue = Array.isArray(room.bluePlayerUids) ? room.bluePlayerUids.indexOf(user.uid) : -1;
                  const existingTeam = idxBlue >= 0 ? "blue" : "red";
                  const fallbackName = (Array.isArray(room.playerNames) && room.playerNames[0]) || cleanName || "لاعب";
                  if (idxRed >= 0 || idxBlue >= 0) {
                    await sdk.setDoc(pRef, {
                      uid: user.uid,
                      name: cleanName && Array.isArray(room.playerNames) && room.playerNames.includes(cleanName) ? cleanName : fallbackName,
                      team: existingTeam,
                      connected: true,
                      foulUntilMs: 0,
                      kicked: false,
                      ready: false,
                      joinedAt: sdk.serverTimestamp(),
                      lastSeenAt: sdk.serverTimestamp(),
                    });
                  }
                }
              } catch (_) {}
            }
            activePresenterCode = code;
            saveActivePresenterRoomCode(code);
            subscribePresenterRoom(code);
            return;
          }
          if (room.status !== "lobby" && !room.allowMidGameJoin) {
            throw new Error("الانضمام مغلق بعد بدء المباراة حتى يفتحه المقدّم");
          }
          const redUids = Array.isArray(room.redPlayerUids) ? room.redPlayerUids : [];
          const blueUids = Array.isArray(room.bluePlayerUids) ? room.bluePlayerUids : [];
          const names = Array.isArray(room.playerNames) ? room.playerNames : [];
          if (redUids.length >= 3 && blueUids.length >= 3) {
            throw new Error("الغرفة ممتلئة");
          }
          if (cleanName.length < 2 || cleanName.length > 20 || !/^[\p{Script=Arabic}a-zA-Z0-9 _-]+$/u.test(cleanName) || !/[\p{Script=Arabic}a-zA-Z0-9]/u.test(cleanName)) {
            throw new Error("يجب أن يكون الاسم بين حرفين و20 حرفاً بدون رموز غريبة");
          }
          if (names.some((n) => String(n || "").trim().toLowerCase() === cleanName.toLowerCase())) {
            throw new Error("هذا الاسم مستخدم داخل الغرفة، اختر اسماً آخر");
          }
          let chosenTeam = "";
          if (preferredTeam === "red" && redUids.length < 3) chosenTeam = "red";
          else if (preferredTeam === "blue" && blueUids.length < 3) chosenTeam = "blue";
          else if (redUids.length <= blueUids.length && redUids.length < 3) chosenTeam = "red";
          else if (blueUids.length < 3) chosenTeam = "blue";
          else throw new Error("الغرفة ممتلئة");

          const batch = sdk.writeBatch(db);
          batch.update(roomRef, {
            memberUids: [...(Array.isArray(room.memberUids) ? room.memberUids : []), user.uid],
            redPlayerUids: chosenTeam === "red" ? [...redUids, user.uid] : redUids,
            bluePlayerUids: chosenTeam === "blue" ? [...blueUids, user.uid] : blueUids,
            playerNames: [...names, cleanName],
            updatedAt: sdk.serverTimestamp(),
          });
          batch.set(sdk.doc(db, "presenter_rooms", code, "players", user.uid), {
            uid: user.uid,
            name: cleanName,
            team: chosenTeam,
            connected: true,
            foulUntilMs: 0,
            kicked: false,
            ready: false,
            joinedAt: sdk.serverTimestamp(),
            lastSeenAt: sdk.serverTimestamp(),
          });
          try {
            await batch.commit();
            activePresenterCode = code;
            saveActivePresenterRoomCode(code);
            subscribePresenterRoom(code);
            return;
          } catch (commitErr) {
            if (commitErr && commitErr.code === "permission-denied" && attempt === 0) {
              continue;
            }
            if (commitErr && commitErr.code === "permission-denied") {
              throw new Error("تعذّر الانضمام الآن، تحقق من الاسم أو حالة الغرفة وحاول مجدداً");
            }
            throw commitErr;
          }
        }
      } catch (err) {
        presenterError =
          err && err.code === "permission-denied"
            ? "هذه الغرفة لم تعد متاحة"
            : ((err && err.message) || "تعذّر الانضمام إلى الغرفة");
      } finally {
        isPresenterLoading = false;
        pushPresenterState();
      }
    },

    async leavePresenterRoom() {
      const code = activePresenterCode || readActivePresenterRoomCode();
      activePresenterCode = "";
      presenterRoom = null;
      presenterPlayers = [];
      presenterHostState = null;
      presenterSubmissions = [];
      isPresenterLoading = false;
      needsPresenterPresenceRestore = false;
      presenterError = "";
      clearActivePresenterRoomCode();
      clearPresenterSubscriptions();
      pushPresenterState();
      if (!code) return;
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user) return;
        const roomRef = sdk.doc(db, "presenter_rooms", code);
        const snap = await sdk.getDoc(roomRef);
        if (!snap.exists()) return;
        const room = snap.data();
        if (room.hostUid === user.uid) {
          await this.deletePresenterSubcollections(code);
          if (room.status === "lobby" && Array.isArray(room.memberUids) && room.memberUids.length <= 1) {
            await sdk.deleteDoc(roomRef);
          } else {
            await sdk.updateDoc(roomRef, {
              status: "closed",
              expireAt: sdk.Timestamp.fromMillis(Date.now() + CLOSED_PRESENTER_TTL_MS),
              updatedAt: sdk.serverTimestamp(),
            });
          }
          try {
            await sdk.deleteDoc(sdk.doc(db, "users", user.uid, "hosted_presenter_rooms", code));
          } catch (_) {}
        } else if (Array.isArray(room.memberUids) && room.memberUids.includes(user.uid)) {
          await sdk.updateDoc(sdk.doc(db, "presenter_rooms", code, "players", user.uid), {
            connected: false,
            lastSeenAt: sdk.serverTimestamp(),
          });
        }
      } catch (err) {
        console.warn("leavePresenterRoom failed", err);
      }
    },

    async syncPresenterRoomJson(updatesJson) {
      const code = activePresenterCode;
      if (!code) return;
      try {
        await ensureFirebase();
        if (!auth.currentUser) return;
        const json = JSON.parse(updatesJson);
        const payload = {};
        const takeStr = (k, maxLen) => (typeof json[k] === "string" ? json[k].slice(0, maxLen) : null);
        const takeArr = (k, maxItems) => (Array.isArray(json[k]) ? json[k].slice(0, maxItems).map((v) => String(v || "")) : null);

        const st = takeStr("status", 20);
        if (st && ["lobby", "setup", "playing", "paused", "closed"].includes(st)) payload.status = st;
        const pm = takeStr("presenceMode", 20);
        if (pm && (pm === "present" || pm === "absent")) payload.presenceMode = pm;
        if ("foulPenaltyEnabled" in json) payload.foulPenaltyEnabled = Boolean(json.foulPenaltyEnabled);
        if ("autoOpenBuzzer" in json) payload.autoOpenBuzzer = Boolean(json.autoOpenBuzzer);
        if ("allowMidGameJoin" in json) payload.allowMidGameJoin = Boolean(json.allowMidGameJoin);
        const rn = takeStr("redName", 60);
        if (rn && rn.trim()) payload.redName = rn.trim();
        const bn = takeStr("blueName", 60);
        if (bn && bn.trim()) payload.blueName = bn.trim();
        const rc = takeStr("redColor", 20);
        if (rc && VALID_COLORS.has(rc)) payload.redColor = rc;
        const bc = takeStr("blueColor", 20);
        if (bc && VALID_COLORS.has(bc)) payload.blueColor = bc;
        const rt = takeStr("redTone", 30);
        if (rt && VALID_TONES.has(rt)) payload.redTone = rt;
        const bt = takeStr("blueTone", 30);
        if (bt && VALID_TONES.has(bt)) payload.blueTone = bt;
        if ("boardSize" in json && [3, 4, 5, 7].includes(Number(json.boardSize))) payload.boardSize = Number(json.boardSize);
        const dm = takeStr("difficultyMode", 20);
        if (dm && ["1", "2", "3", "progressive"].includes(dm)) payload.difficultyMode = dm;
        if ("totalRounds" in json) payload.totalRounds = Math.min(5, Math.max(1, Number(json.totalRounds) || 1));
        if ("currentRound" in json) payload.currentRound = Math.min(5, Math.max(1, Number(json.currentRound) || 1));
        if ("redRoundWins" in json) payload.redRoundWins = Math.min(5, Math.max(0, Number(json.redRoundWins) || 0));
        if ("blueRoundWins" in json) payload.blueRoundWins = Math.min(5, Math.max(0, Number(json.blueRoundWins) || 0));
        const tn = takeStr("turn", 10);
        if (tn === "red" || tn === "blue") payload.turn = tn;
        const bl = takeArr("boardLetters", 49);
        if (bl) payload.boardLetters = bl.map((v) => v.replace(/[<>"'&]/g, "").trim().slice(0, 4) || "أ");
        const bo = takeArr("boardOwners", 49);
        if (bo) payload.boardOwners = bo.map((v) => (v === "red" || v === "blue" ? v : ""));
        if ("selectedR" in json) payload.selectedR = Math.min(6, Math.max(-1, Number(json.selectedR)));
        if ("selectedC" in json) payload.selectedC = Math.min(6, Math.max(-1, Number(json.selectedC)));
        const qs = takeStr("questionState", 24);
        if (qs && ["pick_cell", "reading", "buzz_open", "answering", "resolved", "win"].includes(qs)) payload.questionState = qs;
        [["buzzToken", 48], ["questionLetter", 8], ["questionType", 40], ["publicQuestionText", 400], ["revealedAnswer", 160], ["revealedSubmittedAnswer", 60], ["revealedSubmittedName", 20], ["firstBuzzUid", 128], ["firstBuzzName", 20]].forEach(([k, maxL]) => {
          const v = takeStr(k, maxL);
          if (v !== null) payload[k] = v;
        });
        const fbt = takeStr("firstBuzzTeam", 10);
        if (fbt === "" || fbt === "red" || fbt === "blue") payload.firstBuzzTeam = fbt;
        if ("firstBuzzAtMs" in json) payload.firstBuzzAtMs = Math.max(0, Number(json.firstBuzzAtMs) || 0);
        if ("buzzOpenedAtMs" in json) payload.buzzOpenedAtMs = Math.max(0, Number(json.buzzOpenedAtMs) || 0);
        if ("answerDeadlineMs" in json) payload.answerDeadlineMs = Math.max(0, Number(json.answerDeadlineMs) || 0);
        if ("lockedRed" in json) payload.lockedRed = Boolean(json.lockedRed);
        if ("lockedBlue" in json) payload.lockedBlue = Boolean(json.lockedBlue);
        if ("redCorrect" in json) payload.redCorrect = Math.min(200, Math.max(0, Number(json.redCorrect) || 0));
        if ("blueCorrect" in json) payload.blueCorrect = Math.min(200, Math.max(0, Number(json.blueCorrect) || 0));
        const wt = takeStr("winnerTeam", 10);
        if (wt === "" || wt === "red" || wt === "blue") payload.winnerTeam = wt;
        const wp = takeArr("winningPath", 49);
        if (wp) payload.winningPath = wp.filter((v) => /^\d{1,2},\d{1,2}$/.test(v));
        if ("matchStartedAtMs" in json) payload.matchStartedAtMs = Math.max(0, Number(json.matchStartedAtMs) || 0);
        if ("hostReady" in json) payload.hostReady = Boolean(json.hostReady);

        if (Object.keys(payload).length === 0) return;
        payload.updatedAt = sdk.serverTimestamp();
        await sdk.updateDoc(sdk.doc(db, "presenter_rooms", code), payload);
      } catch (err) {
        presenterError = (err && err.message) || "تعذّر تحديث حالة الغرفة";
        pushPresenterState();
      }
    },

    async savePresenterPrivateQuestion(jsonStr) {
      const code = activePresenterCode;
      if (!code) return;
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user) return;
        const json = JSON.parse(jsonStr);
        await sdk.setDoc(sdk.doc(db, "presenter_rooms", code, "private", "host_state"), {
          hostUid: user.uid,
          questionId: String(json.questionId || "").slice(0, 80),
          questionLetter: String(json.questionLetter || "").slice(0, 8),
          questionType: String(json.questionType || "").slice(0, 40),
          questionText: String(json.questionText || "").slice(0, 400),
          questionAnswer: String(json.questionAnswer || "").slice(0, 160),
          questionAlts: Array.isArray(json.questionAlts) ? json.questionAlts.slice(0, 10).map((s) => String(s || "").slice(0, 160)).filter(Boolean) : [],
          updatedAt: sdk.serverTimestamp(),
        });
      } catch (err) {
        console.warn("savePresenterPrivateQuestion failed", err);
      }
    },

    async movePresenterPlayer(targetUid, targetTeam) {
      const code = activePresenterCode;
      if (!code || !targetUid) return;
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user || !presenterRoom || presenterRoom.hostUid !== user.uid) return;
        const safeTeam = targetTeam === "blue" ? "blue" : "red";
        const withoutRed = (presenterRoom.redPlayerUids || []).filter((u) => u !== targetUid);
        const withoutBlue = (presenterRoom.bluePlayerUids || []).filter((u) => u !== targetUid);
        if (safeTeam === "red" && withoutRed.length >= 3) {
          presenterError = "الفريق الأول مكتمل (3 لاعبين)";
          pushPresenterState();
          return;
        }
        if (safeTeam === "blue" && withoutBlue.length >= 3) {
          presenterError = "الفريق الثاني مكتمل (3 لاعبين)";
          pushPresenterState();
          return;
        }
        const batch = sdk.writeBatch(db);
        batch.update(sdk.doc(db, "presenter_rooms", code), {
          redPlayerUids: safeTeam === "red" ? [...withoutRed, targetUid] : withoutRed,
          bluePlayerUids: safeTeam === "blue" ? [...withoutBlue, targetUid] : withoutBlue,
          updatedAt: sdk.serverTimestamp(),
        });
        batch.update(sdk.doc(db, "presenter_rooms", code, "players", targetUid), {
          team: safeTeam,
          lastSeenAt: sdk.serverTimestamp(),
        });
        await batch.commit();
      } catch (err) {
        presenterError = (err && err.message) || "تعذّر نقل اللاعب";
        pushPresenterState();
      }
    },

    async kickPresenterPlayer(targetUid) {
      const code = activePresenterCode;
      if (!code || !targetUid) return;
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user || !presenterRoom || presenterRoom.hostUid !== user.uid) return;
        const targetPlayer = presenterPlayers.find((p) => p.uid === targetUid);
        const targetName = targetPlayer ? targetPlayer.name : "";
        const nextNames = targetName
          ? (presenterRoom.playerNames || []).filter((n) => n !== targetName)
          : (presenterRoom.playerNames || []);
        const kicked = Array.from(new Set([...(presenterRoom.kickedUids || []), targetUid])).slice(-16);
        const batch = sdk.writeBatch(db);
        batch.update(sdk.doc(db, "presenter_rooms", code), {
          memberUids: (presenterRoom.memberUids || []).filter((u) => u !== targetUid),
          redPlayerUids: (presenterRoom.redPlayerUids || []).filter((u) => u !== targetUid),
          bluePlayerUids: (presenterRoom.bluePlayerUids || []).filter((u) => u !== targetUid),
          playerNames: nextNames,
          kickedUids: kicked,
          updatedAt: sdk.serverTimestamp(),
        });
        if (targetPlayer) {
          batch.update(sdk.doc(db, "presenter_rooms", code, "players", targetUid), {
            kicked: true,
            lastSeenAt: sdk.serverTimestamp(),
          });
        }
        await batch.commit();
      } catch (err) {
        presenterError = (err && err.message) || "تعذّر طرد اللاعب";
        pushPresenterState();
      }
    },

    async claimPresenterBuzz(playerName, team) {
      const dispatch = (ok, won, error = "") => {
        if (typeof window.onAndroidPresenterBuzzResult === "function") {
          window.onAndroidPresenterBuzzResult({ ok, won, error });
        }
      };
      const code = activePresenterCode;
      if (!code) { dispatch(false, false, ""); return; }
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user) { dispatch(false, false, "الجلسة غير متصلة"); return; }
        const safeTeam = team === "blue" ? "blue" : "red";
        const safeName = String(playerName || "").trim().slice(0, 20);
        const roomRef = sdk.doc(db, "presenter_rooms", code);
        const won = await sdk.runTransaction(db, async (tx) => {
          const snap = await tx.get(roomRef);
          if (!snap.exists()) return false;
          const d = snap.data();
          if (d.status !== "playing" || d.questionState !== "buzz_open" || (d.firstBuzzUid || "")) return false;
          if ((safeTeam === "red" && d.lockedRed) || (safeTeam === "blue" && d.lockedBlue)) return false;
          tx.update(roomRef, {
            firstBuzzUid: user.uid,
            firstBuzzName: safeName,
            firstBuzzTeam: safeTeam,
            firstBuzzAtMs: Date.now(),
            questionState: "answering",
            updatedAt: sdk.serverTimestamp(),
          });
          return true;
        });
        dispatch(true, Boolean(won), "");
      } catch (err) {
        dispatch(false, false, (err && err.message) || "");
      }
    },

    async submitPresenterAbsentAnswer(buzzToken, playerName, team, answerText) {
      const dispatch = (ok, error = "") => {
        if (typeof window.onAndroidPresenterSubmitResult === "function") {
          window.onAndroidPresenterSubmitResult({ ok, error });
        }
      };
      const code = activePresenterCode;
      if (!code) { dispatch(false, "لا توجد غرفة نشطة"); return; }
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user) throw new Error("الجلسة غير متصلة");
        const safeToken = String(buzzToken || "").trim().slice(0, 48);
        const cleanAnswer = String(answerText || "").trim().slice(0, 60);
        if (!safeToken || !cleanAnswer) throw new Error("أدخل إجابتك أولاً");
        await sdk.setDoc(sdk.doc(db, "presenter_rooms", code, "submissions", safeToken), {
          uid: user.uid,
          playerName: String(playerName || "").trim().slice(0, 20),
          team: team === "blue" ? "blue" : "red",
          buzzToken: safeToken,
          answerText: cleanAnswer,
          submittedAt: sdk.serverTimestamp(),
        });
        dispatch(true, "");
      } catch (err) {
        dispatch(false, (err && err.message) || "تعذّر إرسال الإجابة");
      }
    },

    async updatePresenterPresence(connected, foulUntilMs) {
      const code = activePresenterCode;
      if (!code) return;
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user) return;
        const payload = {
          connected: Boolean(connected),
          lastSeenAt: sdk.serverTimestamp(),
        };
        if (Number(foulUntilMs) >= 0) payload.foulUntilMs = Number(foulUntilMs);
        await sdk.updateDoc(sdk.doc(db, "presenter_rooms", code, "players", user.uid), payload);
      } catch (_) {}
    },

    async setPresenterPlayerReady(ready) {
      const code = activePresenterCode;
      if (!code) return;
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user) return;
        await sdk.updateDoc(sdk.doc(db, "presenter_rooms", code, "players", user.uid), {
          ready: Boolean(ready),
          lastSeenAt: sdk.serverTimestamp(),
        });
      } catch (err) {
        presenterError = (err && err.message) || "تعذّر تحديث حالة الجاهزية";
        pushPresenterState();
      }
    },

    async resetPresenterPlayersReady() {
      const code = activePresenterCode;
      if (!code) return;
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user || !presenterRoom || presenterRoom.hostUid !== user.uid) return;
        const snap = await sdk.getDocs(sdk.collection(db, "presenter_rooms", code, "players"));
        if (snap.empty) return;
        const batch = sdk.writeBatch(db);
        snap.docs.forEach((d) => {
          batch.update(d.ref, { ready: false, lastSeenAt: sdk.serverTimestamp() });
        });
        await batch.commit();
      } catch (err) {
        console.warn("resetPresenterPlayersReady failed", err);
      }
    },

    async syncPresenterTeamSetup(team, name, color, tone) {
      const code = activePresenterCode;
      if (!code) return;
      try {
        await ensureFirebase();
        if (!auth.currentUser) return;
        const safeTeam = team === "blue" ? "blue" : "red";
        if (!VALID_COLORS.has(color) || !VALID_TONES.has(tone)) return;
        const safeName = String(name || "").trim().slice(0, 60) || (safeTeam === "blue" ? "الفريق الثاني" : "الفريق الأول");
        const payload = safeTeam === "blue"
          ? { blueName: safeName, blueColor: color, blueTone: tone, updatedAt: sdk.serverTimestamp() }
          : { redName: safeName, redColor: color, redTone: tone, updatedAt: sdk.serverTimestamp() };
        await sdk.updateDoc(sdk.doc(db, "presenter_rooms", code), payload);
      } catch (err) {
        presenterError = (err && err.message) || "تعذّر حفظ إعدادات الفريق";
        pushPresenterState();
      }
    },

    getPresenterStateJson() {
      return JSON.stringify(buildPresenterState());
    },

    consumePendingPresenterInvite() {
      const inv = pendingPresenterInvite || readStoredPresenterInvite();
      pendingPresenterInvite = "";
      return inv;
    },
  };

  if (window.location.protocol !== "file:") {
    ensureFirebase().catch((err) => {
      console.warn("Web Firebase initialization skipped:", err);
      isRoomLoading = false;
      isPresenterLoading = false;
      pushRoomState();
      pushPresenterState();
    });
  } else {
    isRoomLoading = false;
    isPresenterLoading = false;
  }
})();
