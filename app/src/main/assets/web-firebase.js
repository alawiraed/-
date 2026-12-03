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

  let pendingInvite = extractRoomCode(window.location.search || "") || extractRoomCode(window.location.hash || "") || readStoredInvite();
  if (pendingInvite) saveStoredInvite(pendingInvite);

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
            roomError = "";
            if (unsubRoom) { unsubRoom(); unsubRoom = null; }
            pushAuthState();
            pushRoomState();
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

          const activeInvite = !activeRoomCode && !isRoomLoading ? readStoredInvite() : "";
          pendingInvite = "";
          if (activeInvite && typeof window.onAndroidRoomInvite === "function") {
            window.onAndroidRoomInvite(activeInvite);
          }
        });

        const initialInv = pendingInvite || readStoredInvite();
        if (initialInv && typeof window.onAndroidRoomInvite === "function") {
          window.onAndroidRoomInvite(initialInv);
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
      pushRoomState();
      return;
    }
    const roomRef = sdk.doc(db, "rooms", code);
    unsubRoom = sdk.onSnapshot(
      roomRef,
      (snap) => {
        if (!snap.exists()) {
          onlineRoom = null;
          activeRoomCode = "";
          if (unsubRoom) { unsubRoom(); unsubRoom = null; }
        } else {
          const data = snap.data();
          onlineRoom = data;
          if (data.status === "finished") {
            activeRoomCode = "";
          }
        }
        pushRoomState();
      },
      (err) => {
        roomError = (err && err.message) || "تعذّر الاتصال بالغرفة";
        pushRoomState();
      }
    );
  }

  function generateCode() {
    let out = "";
    if (window.crypto && typeof window.crypto.getRandomValues === "function") {
      const buf = new Uint32Array(6);
      window.crypto.getRandomValues(buf);
      for (let i = 0; i < 6; i++) {
        out += CODE_CHARS.charAt(buf[i] % CODE_CHARS.length);
      }
      return out;
    }
    for (let i = 0; i < 6; i++) {
      out += CODE_CHARS.charAt(Math.floor(Math.random() * CODE_CHARS.length));
    }
    return out;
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
      const code = activeRoomCode;
      activeRoomCode = "";
      onlineRoom = null;
      roomError = "";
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

    async fetchQuestionReportsAdmin() {
      const dispatch = (ok, reports = [], error = "") => {
        if (typeof window.onAndroidAdminReportsLoaded === "function") {
          window.onAndroidAdminReportsLoaded({ ok, reports, error });
        }
      };
      try {
        await ensureFirebase();
        const user = auth.currentUser;
        if (!user || !user.emailVerified || String(user.email || "").toLowerCase() !== "lapbshaery10@gmail.com") {
          dispatch(false, [], "هذا القسم متاح لمشرف التطبيق فقط");
          return;
        }
        const q = sdk.query(
          sdk.collection(db, "question_reports"),
          sdk.orderBy("createdAt", "desc"),
          sdk.limit(200)
        );
        const snap = await sdk.getDocs(q);
        const reports = snap.docs.map((d) => {
          const data = d.data() || {};
          return {
            id: d.id,
            questionId: data.questionId || "",
            questionLetter: data.questionLetter || "",
            questionText: data.questionText || "",
            reason: data.reason || "other",
            reasonLabel: data.reasonLabel || "سبب آخر",
            note: data.note || "",
            reviewed: Boolean(data.reviewed),
            createdAtMs: tsToMs(data.createdAt),
          };
        });
        dispatch(true, reports, "");
      } catch (err) {
        dispatch(false, [], (err && err.message) || "تعذّر تحميل البلاغات");
      }
    },

    async markQuestionReportReviewed(reportId, reviewed) {
      try {
        await ensureFirebase();
        if (!reportId) return;
        await sdk.updateDoc(sdk.doc(db, "question_reports", String(reportId).trim()), {
          reviewed: Boolean(reviewed),
        });
        await this.fetchQuestionReportsAdmin();
      } catch (err) {
        if (typeof window.onAndroidAdminReportsLoaded === "function") {
          window.onAndroidAdminReportsLoaded({
            ok: false,
            reports: [],
            error: (err && err.message) || "تعذّر تحديث حالة البلاغ",
          });
        }
      }
    },

    async deleteQuestionReport(reportId) {
      try {
        await ensureFirebase();
        if (!reportId) return;
        await sdk.deleteDoc(sdk.doc(db, "question_reports", String(reportId).trim()));
        await this.fetchQuestionReportsAdmin();
      } catch (err) {
        if (typeof window.onAndroidAdminReportsLoaded === "function") {
          window.onAndroidAdminReportsLoaded({
            ok: false,
            reports: [],
            error: (err && err.message) || "تعذّر حذف البلاغ",
          });
        }
      }
    },
  };

  if (window.location.protocol !== "file:") {
    ensureFirebase().catch((err) => {
      console.warn("Web Firebase initialization skipped:", err);
    });
  }
})();
