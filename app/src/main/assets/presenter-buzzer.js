// Presenter Mode with Distributed Buzzers ("مع جرس")
(function initPresenterBuzzer() {
  "use strict";

  const CODE_REGEX = /^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{6}$/;
  const PRESENTER_INVITE_KEY = "lh_pending_presenter_invite";
  const ACTIVE_PRESENTER_ROOM_KEY = "lh_active_presenter_room";
  const PLAYER_ANSWER_DRAFT_KEY = "lh_pb_absent_answer_draft";

  function notifySessionSave() {
    try {
      if (typeof window.saveUiSession === "function") window.saveUiSession();
    } catch (_) {}
  }

  function readSavedActivePresenterRoom() {
    try {
      return extractPresenterCode(sessionStorage.getItem(ACTIVE_PRESENTER_ROOM_KEY) || "");
    } catch (_) {
      return "";
    }
  }

  function savePlayerAbsentDraft(token, text) {
    try {
      if (!token || !text) {
        sessionStorage.removeItem(PLAYER_ANSWER_DRAFT_KEY);
      } else {
        sessionStorage.setItem(PLAYER_ANSWER_DRAFT_KEY, JSON.stringify({ token, text: String(text).slice(0, 60) }));
      }
    } catch (_) {}
  }

  function loadPlayerAbsentDraft(token) {
    if (!token) return "";
    try {
      const raw = sessionStorage.getItem(PLAYER_ANSWER_DRAFT_KEY);
      if (!raw) return "";
      const parsed = JSON.parse(raw);
      return parsed && parsed.token === token ? String(parsed.text || "").slice(0, 60) : "";
    } catch (_) {
      return "";
    }
  }

  function clearPlayerAbsentDraft() {
    try { sessionStorage.removeItem(PLAYER_ANSWER_DRAFT_KEY); } catch (_) {}
  }

  const pb = {
    active: false,
    isHost: false,
    room: null,
    setupDraft: {
      presenceMode: "present", // "present" | "absent"
      foulPenaltyEnabled: true,
      autoOpenBuzzer: true,
    },
    inBuzzerSetup: false,
    privateQuestion: null, // host-only { id, letter, type, question, answer, alt }
    localFoulUntilMs: 0,
    submittedForToken: "",
    submittingAnswer: false,
    pendingBuzzClaim: false,
    lastBuzzTokenPlayed: "",
    lastQuestionKey: "",
    autoOpenTimeoutId: null,
    absentTimeoutCheckId: null,
    playerTimerIntervalId: null,
    heartbeatIntervalId: null,
    foulRefreshTimeoutId: null,
    absentAnswerStartedKey: "",
    absentAnswerStartedAtMs: 0,
    wonCountdownKey: "",
    wonCountdownDeadlineMs: 0,
    wasActiveHostOrPlayer: false,
    creatingFromChoice: false,
    applyingRemoteSetup: false,
    teamSyncTimerId: null,
    pendingHostSync: null,
  };

  function bridge() {
    return window.AndroidBridge || null;
  }

  function extractPresenterCode(raw) {
    if (!raw || typeof raw !== "string") return "";
    const trimmed = raw.trim();
    const qMatch = trimmed.match(/[?&#]p_room=([A-Za-z0-9]{6})/);
    if (qMatch) {
      const c = qMatch[1].toUpperCase();
      return CODE_REGEX.test(c) ? c : "";
    }
    const pMatch = trimmed.match(/presenter\/([A-Za-z0-9]{6})/);
    if (pMatch) {
      const c = pMatch[1].toUpperCase();
      return CODE_REGEX.test(c) ? c : "";
    }
    const up = trimmed.toUpperCase();
    return CODE_REGEX.test(up) ? up : "";
  }

  function savePendingPresenterInvite(rawCode) {
    const c = extractPresenterCode(rawCode);
    if (!c) return "";
    try { sessionStorage.setItem(PRESENTER_INVITE_KEY, c); } catch (_) {}
    return c;
  }

  function clearPendingPresenterInvite() {
    try { sessionStorage.removeItem(PRESENTER_INVITE_KEY); } catch (_) {}
  }

  function loadPendingPresenterInvite() {
    try {
      return extractPresenterCode(sessionStorage.getItem(PRESENTER_INVITE_KEY) || "");
    } catch (_) {
      return "";
    }
  }

  function genBuzzToken() {
    return `bt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function clearHostAsyncTimers() {
    clearTimeout(pb.autoOpenTimeoutId);
    pb.autoOpenTimeoutId = null;
    clearInterval(pb.absentTimeoutCheckId);
    pb.absentTimeoutCheckId = null;
  }

  function stopPlayerLoopTimers() {
    clearInterval(pb.playerTimerIntervalId);
    pb.playerTimerIntervalId = null;
    clearInterval(pb.heartbeatIntervalId);
    pb.heartbeatIntervalId = null;
    clearTimeout(pb.foulRefreshTimeoutId);
    pb.foulRefreshTimeoutId = null;
  }

  function markPendingHostSync(payload) {
    if (!payload || typeof payload !== "object") return;
    const prev = pb.pendingHostSync && Date.now() <= pb.pendingHostSync.expiresAtMs ? pb.pendingHostSync : {};
    const next = { ...prev, expiresAtMs: Date.now() + 2500 };
    [
      "status",
      "questionState",
      "buzzToken",
      "hostReady",
      "presenceMode",
      "foulPenaltyEnabled",
      "autoOpenBuzzer",
    ].forEach((k) => {
      if (Object.prototype.hasOwnProperty.call(payload, k)) {
        next[k] = payload[k];
      }
    });
    pb.pendingHostSync = next;
  }

  function syncHostPayload(payload) {
    markPendingHostSync(payload);
    const b = bridge();
    if (b && typeof b.syncPresenterRoomJson === "function") {
      try { b.syncPresenterRoomJson(JSON.stringify(payload)); } catch (_) {}
    }
  }

  function saveHostPrivate(q) {
    const b = bridge();
    if (!b || typeof b.savePresenterPrivateQuestion !== "function") return;
    const payload = q ? {
      questionId: String(q.id || ""),
      questionLetter: String(q.letter || ""),
      questionType: String(q.type || "مباشر"),
      questionText: String(q.question || "").slice(0, 400),
      questionAnswer: String(q.answer || "").slice(0, 160),
      questionAlts: Array.isArray(q.alt) ? q.alt.slice(0, 10) : [],
    } : {
      questionId: "",
      questionLetter: "",
      questionType: "",
      questionText: "",
      questionAnswer: "",
      questionAlts: [],
    };
    try { b.savePresenterPrivateQuestion(JSON.stringify(payload)); } catch (_) {}
  }

  function getPresenceLabel(mode) {
    return mode === "absent"
      ? "غائب (تظهر الأسئلة للاعبين)"
      : "حاضر (أقرأ الأسئلة بصوتي)";
  }

  function isAnswerMatchSuggested(typedText, qObj) {
    if (!typedText || !qObj || !qObj.answer) return false;
    try {
      if (typeof window.evaluateOnlineAnswer === "function") {
        if (window.evaluateOnlineAnswer(typedText, qObj).isCorrect) return true;
      }
      if (typeof window.normalizeArabicAnswer === "function" && typeof window.stripArabicDefiniteArticle === "function") {
        const cleanTyped = window.stripArabicDefiniteArticle(window.normalizeArabicAnswer(typedText));
        if (!cleanTyped) return false;
        const cands = [qObj.answer, ...(Array.isArray(qObj.alt) ? qObj.alt : [])];
        return cands.some((c) => window.stripArabicDefiniteArticle(window.normalizeArabicAnswer(c)) === cleanTyped);
      }
    } catch (_) {}
    return false;
  }

  function openChoiceModal() {
    const modal = document.getElementById("presenterChoiceModal");
    if (modal) modal.classList.remove("hidden");
  }

  function closeChoiceModal() {
    const modal = document.getElementById("presenterChoiceModal");
    if (modal) modal.classList.add("hidden");
  }

  function startBuzzerSetupFromChoice() {
    closeChoiceModal();
    if (typeof window.leaveOnlineRoomIfActive === "function") window.leaveOnlineRoomIfActive();
    leavePresenterRoomIfActive(false);
    const b = bridge();
    if (!b || typeof b.createPresenterRoom !== "function") {
      if (typeof window.showToast === "function") window.showToast("إنشاء غرفة المقدّم يتطلب اتصالاً سحابياً");
      return;
    }
    window.state.presenterMode = true;
    pb.inBuzzerSetup = false;
    pb.creatingFromChoice = true;
    pb.setupDraft = {
      presenceMode: "present",
      foulPenaltyEnabled: true,
      autoOpenBuzzer: true,
    };
    showCreatingLobbyScreen();
    onSetupCreatePresenterRoom();
    notifySessionSave();
  }

  function showCreatingLobbyScreen() {
    if (typeof window.hideAllScreens === "function") window.hideAllScreens();
    const scr = document.getElementById("presenterBuzzerLobbyScreen");
    if (scr) scr.classList.remove("hidden");
    window.state.phase = "presenter_lobby";
    const codeEl = document.getElementById("presenterLobbyCode");
    const linkEl = document.getElementById("presenterLobbyLink");
    const shareWrap = document.getElementById("presenterLobbyShareCard");
    const startBtn = document.getElementById("btnPresenterLobbyStart");
    const waitHint = document.getElementById("presenterLobbyPlayerWaitHint");
    const redList = document.getElementById("presenterLobbyRedList");
    const blueList = document.getElementById("presenterLobbyBlueList");
    if (codeEl) codeEl.textContent = "......";
    if (linkEl) linkEl.textContent = "";
    if (shareWrap) shareWrap.classList.add("hidden");
    if (startBtn) startBtn.classList.add("hidden");
    if (redList) redList.innerHTML = "";
    if (blueList) blueList.innerHTML = "";
    if (waitHint) {
      waitHint.classList.remove("hidden");
      waitHint.textContent = "جاري إنشاء غرفة المقدّم... يرجى الانتظار";
    }
    window.scrollTo(0, 0);
  }

  function startLegacyNoBuzzerFromChoice() {
    closeChoiceModal();
    pb.inBuzzerSetup = false;
    const promptModal = document.getElementById("bigScreenPromptModal");
    if (promptModal) {
      promptModal.classList.remove("hidden");
    } else {
      window.state.presenterMode = true;
      if (typeof window.leaveOnlineRoomIfActive === "function") window.leaveOnlineRoomIfActive();
      if (typeof window.goToSetup === "function") window.goToSetup(false);
    }
    notifySessionSave();
  }

  function openJoinScreen(prefillCode = "") {
    closeChoiceModal();
    clearHostAsyncTimers();
    if (typeof window.hideAllScreens === "function") window.hideAllScreens();
    const scr = document.getElementById("presenterJoinScreen");
    if (scr) scr.classList.remove("hidden");
    window.state.phase = "presenter_join";
    const codeInput = document.getElementById("presenterJoinCodeInput");
    if (codeInput && prefillCode) {
      codeInput.value = extractPresenterCode(prefillCode) || prefillCode;
    }
    const errBox = document.getElementById("presenterJoinError");
    if (errBox && !pb.room?.error) {
      errBox.textContent = "";
      errBox.classList.add("hidden");
    }
    window.scrollTo(0, 0);
    notifySessionSave();
  }

  function openLobbyScreen() {
    const scr = document.getElementById("presenterBuzzerLobbyScreen");
    const wasHidden = !scr || scr.classList.contains("hidden");
    if (wasHidden) {
      if (typeof window.hideAllScreens === "function") window.hideAllScreens();
      if (scr) scr.classList.remove("hidden");
      window.scrollTo(0, 0);
    }
    window.state.phase = "presenter_lobby";
    renderLobbyUI();
    notifySessionSave();
  }

  function openPlayerScreen() {
    const scr = document.getElementById("presenterPlayerScreen");
    const wasHidden = !scr || scr.classList.contains("hidden");
    if (wasHidden) {
      if (typeof window.hideAllScreens === "function") window.hideAllScreens();
      if (scr) scr.classList.remove("hidden");
      document.body.classList.add("in-game-screen");
      if (typeof window.syncAndroidInGameScreen === "function") window.syncAndroidInGameScreen(true);
      window.scrollTo(0, 0);
    }
    window.state.phase = "presenter_player";
    startPlayerHeartbeatAndTicker();
    renderPlayerScreenUI();
    notifySessionSave();
  }

  function leavePresenterRoomIfActive(silent = false) {
    clearHostAsyncTimers();
    stopPlayerLoopTimers();
    clearPlayerAbsentDraft();
    const wasActive = Boolean(pb.active || (pb.room && pb.room.roomCode));
    pb.active = false;
    pb.isHost = false;
    pb.room = null;
    pb.privateQuestion = null;
    pb.submittedForToken = "";
    pb.submittingAnswer = false;
    pb.pendingBuzzClaim = false;
    pb.lastBuzzTokenPlayed = "";
    pb.lastQuestionKey = "";
    pb.absentAnswerStartedKey = "";
    pb.absentAnswerStartedAtMs = 0;
    pb.wonCountdownKey = "";
    pb.wonCountdownDeadlineMs = 0;
    pb.wasActiveHostOrPlayer = false;
    pb.creatingFromChoice = false;
    pb.applyingRemoteSetup = false;
    clearTimeout(pb.teamSyncTimerId);
    pb.teamSyncTimerId = null;
    pb.inBuzzerSetup = false;
    pb.pendingHostSync = null;
    const gScr = document.getElementById("gameScreen");
    if (gScr) gScr.classList.remove("presenter-buzzer-host");
    const banner = document.getElementById("hostBuzzBanner");
    if (banner) banner.classList.add("hidden");
    const subBox = document.getElementById("hostSubmissionBox");
    if (subBox) subBox.classList.add("hidden");
    const setupBanner = document.getElementById("presenterSetupBanner");
    if (setupBanner) setupBanner.classList.add("hidden");
    const boardSvg = document.getElementById("playerBoardSvg");
    if (boardSvg) boardSvg.innerHTML = "";
    if (wasActive && !silent) {
      const b = bridge();
      if (b && typeof b.leavePresenterRoom === "function") {
        try { b.leavePresenterRoom(); } catch (_) {}
      }
    }
    renderSetupDraftUI();
  }

  function isSharedSetup() {
    return Boolean(pb.active && pb.room && pb.room.status === "setup");
  }

  function canEditSlotInSharedSetup(slot) {
    if (!isSharedSetup()) return true;
    if (pb.isHost) return true;
    const myTeam = pb.room && pb.room.myTeam === "blue" ? "blue" : "red";
    return slot === myTeam;
  }

  function getActivePlayers(r) {
    return ((r && r.players) || []).filter((p) => !p.kicked);
  }

  function renderSetupDraftUI() {
    const card = document.getElementById("presenterBuzzerConfigCard");
    const setupBanner = document.getElementById("presenterSetupBanner");
    const startBtn = document.getElementById("btnStartGame");
    const cancelBtn = document.getElementById("btnCancelReady");
    const kbGroup = document.getElementById("setupAdvancedDetails") || document.getElementById("setupKeyboardGroup");
    const isOnline = Boolean(window.state && window.state.online && window.state.online.active);
    const shared = isSharedSetup();
    const isBuzzerSetup = Boolean(!isOnline && (shared || (pb.inBuzzerSetup && window.state && window.state.presenterMode)));

    if (card) {
      card.classList.toggle("hidden", !isBuzzerSetup);
      card.classList.toggle("role-locked", shared && !pb.isHost);
    }
    if (setupBanner) setupBanner.classList.toggle("hidden", !shared);
    if (kbGroup) kbGroup.classList.toggle("hidden", Boolean(shared));

    const setupTitle = document.getElementById("setupScreenTitle");
    const setupSub = document.getElementById("setupScreenSubtitle");
    const setBtnLabel = (btn, text) => {
      if (!btn) return;
      const lbl = btn.querySelector("span:last-child");
      if (lbl) lbl.textContent = text;
      else btn.textContent = text;
    };

    if (shared && pb.room) {
      const r = pb.room;
      const isHost = Boolean(r.isHost);
      const players = getActivePlayers(r);
      const redPlayers = players.filter((p) => p.team === "red");
      const bluePlayers = players.filter((p) => p.team === "blue");
      const readyPlayers = players.filter((p) => Boolean(p.ready)).length;
      const totalParticipants = 1 + players.length;
      const totalReady = (r.hostReady ? 1 : 0) + readyPlayers;
      const hasBothTeams = redPlayers.length >= 1 && bluePlayers.length >= 1;
      const allReady = Boolean(r.hostReady && hasBothTeams && readyPlayers === players.length);
      const myReady = isHost ? Boolean(r.hostReady) : Boolean(r.myReady);

      if (setupTitle) setupTitle.textContent = "إعداد المباراة (مع جرس)";
      if (setupSub) {
        setupSub.textContent = isHost
          ? "اضبط إعدادات المباراة والفريقين ثم اضغط «انتهاء»؛ وعندما ينتهي الجميع سيظهر لك زر «ابدأ المباراة»"
          : "اختر اسم فريقك ولونه ونغمته ثم اضغط «انتهاء» بانتظار اكتمال الجميع";
      }

      const codeEl = document.getElementById("presenterSetupCode");
      const modePill = document.getElementById("presenterSetupModePill");
      const countEl = document.getElementById("presenterSetupReadyCount");
      const chipsWrap = document.getElementById("presenterSetupReadyList");
      const hintEl = document.getElementById("presenterSetupHint");

      if (codeEl) codeEl.textContent = r.roomCode || "------";
      if (modePill) modePill.textContent = getPresenceLabel(r.presenceMode);
      if (countEl) countEl.textContent = `جاهزون: ${totalReady}/${totalParticipants}`;

      if (chipsWrap) {
        chipsWrap.innerHTML = "";
        const mkChip = (label, isDone, cls = "") => {
          const chip = document.createElement("span");
          chip.className = `room-player-chip ${cls} ${isDone ? "player-ready" : "waiting"}`.trim();
          chip.textContent = `${label}${isDone ? " ✓ انتهى" : " • جاري الإعداد"}`;
          return chip;
        };
        chipsWrap.appendChild(mkChip(`المقدّم: ${r.hostName || "المقدّم"}`, Boolean(r.hostReady)));
        redPlayers.forEach((p) => {
          chipsWrap.appendChild(mkChip(`▲ ${p.name}`, Boolean(p.ready)));
        });
        bluePlayers.forEach((p) => {
          chipsWrap.appendChild(mkChip(`◆ ${p.name}`, Boolean(p.ready)));
        });
      }

      if (hintEl) {
        if (!hasBothTeams) {
          hintEl.textContent = "يجب وجود لاعب واحد على الأقل في كل فريق لبدء المباراة.";
        } else if (allReady) {
          hintEl.textContent = isHost
            ? "اكتمل الجميع! اضغط «ابدأ المباراة» للانطلاق الآن."
            : "انتهى الجميع — بانتظار ضغط المقدّم على «ابدأ المباراة»...";
        } else if (myReady) {
          hintEl.textContent = `تم تسجيل انتهائك (${totalReady}/${totalParticipants}) — بانتظار انتهاء البقية، ويمكنك التعديل عبر «إلغاء الانتهاء».`;
        } else {
          hintEl.textContent = "بعد الانتهاء من الاسم واللون والنغمة والإعدادات اضغط زر «انتهاء».";
        }
      }

      if (typeof window.syncSegmentedValue === "function") {
        window.syncSegmentedValue("presenterPresenceGroup", r.presenceMode === "absent" ? "absent" : "present");
        window.syncSegmentedValue("presenterFoulGroup", r.foulPenaltyEnabled ? "on" : "off");
        window.syncSegmentedValue("presenterAutoOpenGroup", r.autoOpenBuzzer ? "auto" : "manual");
      }
      ["presenterPresenceGroup", "presenterFoulGroup", "presenterAutoOpenGroup"].forEach((gId) => {
        const g = document.getElementById(gId);
        if (g) g.querySelectorAll(".seg-btn").forEach((btn) => { btn.disabled = !isHost; });
      });

      if (startBtn) {
        if (allReady && isHost) {
          startBtn.disabled = false;
          setBtnLabel(startBtn, "ابدأ المباراة");
        } else if (allReady && !isHost) {
          startBtn.disabled = true;
          setBtnLabel(startBtn, "الجميع جاهز — بانتظار المقدّم");
        } else if (myReady) {
          startBtn.disabled = true;
          setBtnLabel(startBtn, `بانتظار انتهاء الجميع (${totalReady}/${totalParticipants})`);
        } else {
          startBtn.disabled = false;
          setBtnLabel(startBtn, "انتهاء");
        }
      }
      if (cancelBtn) {
        cancelBtn.classList.toggle("hidden", !myReady);
        cancelBtn.disabled = false;
        setBtnLabel(cancelBtn, "إلغاء الانتهاء");
      }
      if (typeof window.updateSetupPermissionsUI === "function") window.updateSetupPermissionsUI();
      if (typeof window.renderColorPickers === "function") window.renderColorPickers();
      if (typeof window.renderTonePickers === "function") window.renderTonePickers();
      return;
    }

    if (isBuzzerSetup) {
      if (setupTitle) setupTitle.textContent = "إعدادات وضع المقدّم (مع جرس)";
      if (setupSub) setupSub.textContent = "اختر وضع قراءة الأسئلة وإعدادات الجرس واللوحة ثم أنشئ غرفة اللاعبين";
      if (startBtn && !isOnline) {
        setBtnLabel(startBtn, "إنشاء غرفة المقدّم");
        startBtn.disabled = Boolean(pb.room && pb.room.isLoading);
      }
      if (typeof window.syncSegmentedValue === "function") {
        window.syncSegmentedValue("presenterPresenceGroup", pb.setupDraft.presenceMode);
        window.syncSegmentedValue("presenterFoulGroup", pb.setupDraft.foulPenaltyEnabled ? "on" : "off");
        window.syncSegmentedValue("presenterAutoOpenGroup", pb.setupDraft.autoOpenBuzzer ? "auto" : "manual");
      }
      ["presenterPresenceGroup", "presenterFoulGroup", "presenterAutoOpenGroup"].forEach((gId) => {
        const g = document.getElementById(gId);
        if (g) g.querySelectorAll(".seg-btn").forEach((btn) => { btn.disabled = false; });
      });
    } else if (!isOnline) {
      if (startBtn) {
        setBtnLabel(startBtn, "ابدأ المباراة");
        startBtn.disabled = false;
      }
      if (cancelBtn) {
        cancelBtn.classList.add("hidden");
        setBtnLabel(cancelBtn, "إلغاء الاستعداد");
      }
      ["presenterPresenceGroup", "presenterFoulGroup", "presenterAutoOpenGroup"].forEach((gId) => {
        const g = document.getElementById(gId);
        if (g) g.querySelectorAll(".seg-btn").forEach((btn) => { btn.disabled = false; });
      });
    }
  }

  function enterSetupFromLobby() {
    const r = pb.room;
    if (!r || !r.isHost) return;
    const redPlayers = (r.players || []).filter((p) => p.team === "red" && !p.kicked);
    const bluePlayers = (r.players || []).filter((p) => p.team === "blue" && !p.kicked);
    if (redPlayers.length < 1 || bluePlayers.length < 1) {
      if (typeof window.showToast === "function") window.showToast("يجب وجود لاعب واحد على الأقل في كل فريق");
      return;
    }
    const b = bridge();
    if (b && typeof b.resetPresenterPlayersReady === "function") {
      try { b.resetPresenterPlayersReady(); } catch (_) {}
    }
    syncHostPayload({
      status: "setup",
      hostReady: false,
    });
    openSharedSetupScreen();
  }

  function openSharedSetupScreen() {
    const r = pb.room;
    if (!r) return;
    const st = window.state;
    const scr = document.getElementById("setupScreen");
    const wasHidden = !scr || scr.classList.contains("hidden");
    pb.applyingRemoteSetup = true;
    try {
      const redInput = document.getElementById("redTeamInput");
      const blueInput = document.getElementById("blueTeamInput");
      if (redInput && document.activeElement !== redInput && redInput.value !== st.config.redName) {
        redInput.value = st.config.redName;
      }
      if (blueInput && document.activeElement !== blueInput && blueInput.value !== st.config.blueName) {
        blueInput.value = st.config.blueName;
      }
      if (typeof window.syncSegmentedValue === "function") {
        window.syncSegmentedValue("boardSizeGroup", st.config.boardSize);
        window.syncSegmentedValue("roundsCountGroup", st.config.totalRounds);
        window.syncSegmentedValue("difficultyModeGroup", st.config.difficultyMode || "progressive");
      }
      if (typeof window.applyTeamColorVars === "function") window.applyTeamColorVars();
    } finally {
      pb.applyingRemoteSetup = false;
    }
    if (wasHidden) {
      if (typeof window.hideAllScreens === "function") window.hideAllScreens();
      if (scr) {
        scr.classList.add("presenter-mode");
        scr.classList.remove("hidden");
      }
      document.body.classList.remove("in-game-screen");
      if (typeof window.syncAndroidInGameScreen === "function") window.syncAndroidInGameScreen(false);
      window.scrollTo(0, 0);
    }
    st.phase = "setup";
    renderSetupDraftUI();
    notifySessionSave();
  }

  function syncSetupSettingsFromUI(slotOverride = "", extraHostFields = null) {
    if (!isSharedSetup() || pb.applyingRemoteSetup || !pb.room) return;
    const c = window.state.config;
    const rInp = document.getElementById("redTeamInput");
    const bInp = document.getElementById("blueTeamInput");
    const def1 = (window.TEAM_COLORS[c.redColor] || window.TEAM_COLORS.orange).teamDefault;
    const def2 = (window.TEAM_COLORS[c.blueColor] || window.TEAM_COLORS.blue).teamDefault;
    const redName = ((rInp && rInp.value.trim()) || c.redName || def1).slice(0, 60);
    const blueName = ((bInp && bInp.value.trim()) || c.blueName || def2).slice(0, 60);
    c.redName = redName;
    c.blueName = blueName;

    if (pb.isHost) {
      const bSize = typeof window.normalizeBoardSize === "function" ? window.normalizeBoardSize(c.boardSize) : (Number(c.boardSize) || 5);
      const rounds = Math.min(5, Math.max(1, Number(c.totalRounds) || 1));
      const diff = ["1", "2", "3", "progressive"].includes(String(c.difficultyMode)) ? String(c.difficultyMode) : "progressive";
      const payload = {
        redName,
        blueName,
        redColor: c.redColor,
        blueColor: c.blueColor,
        redTone: c.redTone,
        blueTone: c.blueTone,
        boardSize: bSize,
        totalRounds: rounds,
        difficultyMode: diff,
      };
      if (extraHostFields && typeof extraHostFields === "object") {
        Object.assign(payload, extraHostFields);
      }
      syncHostPayload(payload);
    } else {
      const team = slotOverride || (pb.room.myTeam === "blue" ? "blue" : "red");
      if (team !== (pb.room.myTeam === "blue" ? "blue" : "red")) return;
      const b = bridge();
      if (b && typeof b.syncPresenterTeamSetup === "function") {
        try {
          if (team === "blue") {
            b.syncPresenterTeamSetup("blue", blueName, c.blueColor, c.blueTone);
          } else {
            b.syncPresenterTeamSetup("red", redName, c.redColor, c.redTone);
          }
        } catch (_) {}
      }
    }
  }

  function onSharedSetupActionClicked() {
    if (!isSharedSetup() || !pb.room) return false;
    const r = pb.room;
    const isHost = Boolean(r.isHost);
    const players = getActivePlayers(r);
    const redPlayers = players.filter((p) => p.team === "red");
    const bluePlayers = players.filter((p) => p.team === "blue");
    const hasBothTeams = redPlayers.length >= 1 && bluePlayers.length >= 1;
    const readyPlayers = players.filter((p) => Boolean(p.ready)).length;
    const allReady = Boolean(r.hostReady && hasBothTeams && readyPlayers === players.length);

    if (allReady && isHost) {
      startMatchFromLobby(false);
      return true;
    }

    const myReady = isHost ? Boolean(r.hostReady) : Boolean(r.myReady);
    if (myReady) {
      if (typeof window.showToast === "function") {
        window.showToast(
          !hasBothTeams
            ? "يجب وجود لاعب واحد على الأقل في كل فريق"
            : (allReady ? "الجميع جاهز — بانتظار بدء المقدّم للمباراة" : "تم تسجيل انتهائك — بانتظار انتهاء الجميع")
        );
      }
      return true;
    }

    // Flush any pending team name edits atomically with ready state
    clearTimeout(pb.teamSyncTimerId);
    pb.teamSyncTimerId = null;

    if (isHost) {
      syncSetupSettingsFromUI("", { hostReady: true });
    } else {
      syncSetupSettingsFromUI();
      const b = bridge();
      if (b && typeof b.setPresenterPlayerReady === "function") {
        try { b.setPresenterPlayerReady(true); } catch (_) {}
      }
    }
    if (typeof window.showToast === "function") {
      window.showToast("تم تسجيل انتهائك — بانتظار انتهاء البقية");
    }
    return true;
  }

  function onSharedSetupCancelReady() {
    if (!isSharedSetup() || !pb.room) return false;
    if (pb.isHost) {
      if (!pb.room.hostReady) return true;
      syncHostPayload({ hostReady: false });
    } else {
      if (!pb.room.myReady) return true;
      const b = bridge();
      if (b && typeof b.setPresenterPlayerReady === "function") {
        try { b.setPresenterPlayerReady(false); } catch (_) {}
      }
    }
    if (typeof window.showToast === "function") {
      window.showToast("تم إلغاء الانتهاء — يمكنك تعديل الإعدادات");
    }
    return true;
  }

  function onSetupCreatePresenterRoom() {
    const b = bridge();
    if (!b || typeof b.createPresenterRoom !== "function") {
      if (typeof window.showToast === "function") window.showToast("إنشاء غرفة المقدّم يتطلب اتصالاً سحابياً");
      return;
    }
    const c = window.state.config;
    const def1 = (window.TEAM_COLORS[c.redColor] || window.TEAM_COLORS.orange).teamDefault;
    const def2 = (window.TEAM_COLORS[c.blueColor] || window.TEAM_COLORS.blue).teamDefault;
    const rInp = document.getElementById("redTeamInput");
    const bInp = document.getElementById("blueTeamInput");
    const redName = (rInp && rInp.value.trim()) || def1;
    const blueName = (bInp && bInp.value.trim()) || def2;
    c.redName = redName;
    c.blueName = blueName;
    const bSize = typeof window.normalizeBoardSize === "function" ? window.normalizeBoardSize(c.boardSize) : (Number(c.boardSize) || 5);
    const rounds = Math.min(5, Math.max(1, Number(c.totalRounds) || 1));
    const diff = ["1", "2", "3", "progressive"].includes(String(c.difficultyMode)) ? String(c.difficultyMode) : "progressive";
    b.createPresenterRoom(
      c.redColor,
      c.blueColor,
      c.redTone,
      c.blueTone,
      redName,
      blueName,
      bSize,
      rounds,
      diff,
      pb.setupDraft.presenceMode,
      Boolean(pb.setupDraft.foulPenaltyEnabled),
      Boolean(pb.setupDraft.autoOpenBuzzer)
    );
  }

  function renderLobbyUI() {
    const r = pb.room;
    if (!r || !r.active) return;

    const isHost = Boolean(r.isHost);
    const codeEl = document.getElementById("presenterLobbyCode");
    const linkEl = document.getElementById("presenterLobbyLink");
    const qrBox = document.getElementById("presenterLobbyQrBox");
    const modeBadge = document.getElementById("presenterLobbyPresenceBadge");
    const rulesSummary = document.getElementById("presenterLobbyRulesSummary");
    const startBtn = document.getElementById("btnPresenterLobbyStart");
    const playerWaitHint = document.getElementById("presenterLobbyPlayerWaitHint");
    const shareWrap = document.getElementById("presenterLobbyShareCard");

    if (codeEl) codeEl.textContent = r.roomCode || "------";
    if (linkEl) linkEl.textContent = r.shareLink || r.deepLink || "";
    if (modeBadge) modeBadge.textContent = getPresenceLabel(r.presenceMode);
    if (rulesSummary) {
      const foulTxt = r.foulPenaltyEnabled ? "الضغط المبكر: مفعّل (~2 ث)" : "الضغط المبكر: معطّل";
      const openTxt = r.autoOpenBuzzer ? "فتح الجرس: تلقائي" : "فتح الجرس: يدوي من المقدّم";
      rulesSummary.textContent = `${foulTxt} • ${openTxt}`;
    }
    const qrRenderer = typeof window.generateQrMarkup === "function"
      ? window.generateQrMarkup
      : (typeof window.generateQrSvg === "function" ? window.generateQrSvg : null);
    if (qrBox && qrRenderer) {
      const qrTarget = r.shareLink || r.deepLink || r.roomCode || "";
      if (!qrTarget) {
        qrBox.dataset.qrTarget = "";
        qrBox.innerHTML = "";
      } else if (qrBox.dataset.qrTarget !== qrTarget || !qrBox.innerHTML) {
        const markup = qrRenderer(qrTarget, 176);
        if (markup) {
          qrBox.dataset.qrTarget = qrTarget;
          qrBox.innerHTML = markup;
        } else {
          qrBox.dataset.qrTarget = "";
          qrBox.innerHTML = "";
        }
      }
    }
    if (shareWrap) shareWrap.classList.toggle("hidden", !isHost);

    const redPlayers = (r.players || []).filter((p) => p.team === "red" && !p.kicked);
    const bluePlayers = (r.players || []).filter((p) => p.team === "blue" && !p.kicked);

    const redTitle = document.getElementById("presenterLobbyRedTitle");
    const blueTitle = document.getElementById("presenterLobbyBlueTitle");
    if (redTitle) redTitle.textContent = `▲ ${r.redName || "الفريق الأول"} (${redPlayers.length}/3)`;
    if (blueTitle) blueTitle.textContent = `◆ ${r.blueName || "الفريق الثاني"} (${bluePlayers.length}/3)`;

    renderLobbyTeamColumn("presenterLobbyRedList", redPlayers, "red", isHost, bluePlayers.length);
    renderLobbyTeamColumn("presenterLobbyBlueList", bluePlayers, "blue", isHost, redPlayers.length);

    if (startBtn) {
      startBtn.classList.toggle("hidden", !isHost);
      const canStart = redPlayers.length >= 1 && bluePlayers.length >= 1;
      startBtn.disabled = !canStart;
      startBtn.textContent = canStart
        ? "ابدأ"
        : "ابدأ (يلزم لاعب واحد في كل فريق)";
    }
    if (playerWaitHint) {
      playerWaitHint.classList.toggle("hidden", isHost);
      const teamLabel = r.myTeam === "blue" ? (r.blueName || "الفريق الثاني") : (r.redName || "الفريق الأول");
      playerWaitHint.textContent = `أنت مسجّل باسم «${r.myName || "لاعب"}» في ${teamLabel} — بانتظار ضغط المقدّم على «ابدأ» للانتقال للإعدادات...`;
    }
  }

  function renderLobbyTeamColumn(containerId, list, team, isHost, otherCount) {
    const el = document.getElementById(containerId);
    if (!el) return;
    el.innerHTML = "";
    if (!list.length) {
      const empty = document.createElement("div");
      empty.className = "pb-empty-slot";
      empty.textContent = "بانتظار انضمام لاعب...";
      el.appendChild(empty);
      return;
    }
    list.forEach((p) => {
      const row = document.createElement("div");
      row.className = "pb-player-row";
      const meta = document.createElement("div");
      meta.className = "pb-player-meta";
      const dot = document.createElement("span");
      dot.className = "pb-conn-dot " + (p.connected ? "on" : "off");
      const nm = document.createElement("span");
      nm.className = "pb-player-name";
      nm.textContent = p.name + (p.uid === (pb.room && pb.room.myUid) ? " (أنت)" : "");
      meta.appendChild(dot);
      meta.appendChild(nm);
      row.appendChild(meta);

      if (isHost) {
        const actions = document.createElement("div");
        actions.className = "pb-player-actions";
        const targetTeam = team === "red" ? "blue" : "red";
        const moveBtn = document.createElement("button");
        moveBtn.type = "button";
        moveBtn.className = "btn btn-sm";
        moveBtn.textContent = "نقل ⇄";
        moveBtn.disabled = otherCount >= 3;
        moveBtn.title = otherCount >= 3 ? "الفريق الآخر مكتمل" : "نقل للفريق الآخر";
        moveBtn.addEventListener("click", () => {
          const b = bridge();
          if (b && typeof b.movePresenterPlayer === "function") b.movePresenterPlayer(p.uid, targetTeam);
        });

        const kickBtn = document.createElement("button");
        kickBtn.type = "button";
        kickBtn.className = "btn btn-sm btn-danger";
        kickBtn.textContent = "طرد";
        kickBtn.addEventListener("click", () => {
          const b = bridge();
          if (b && typeof b.kickPresenterPlayer === "function") b.kickPresenterPlayer(p.uid);
        });

        actions.appendChild(moveBtn);
        actions.appendChild(kickBtn);
        row.appendChild(actions);
      }
      el.appendChild(row);
    });
  }

  function startMatchFromLobby(continueSeries = false, starterTurn = null) {
    const r = pb.room;
    if (!r || !r.isHost) return;
    const redPlayers = (r.players || []).filter((p) => p.team === "red" && !p.kicked);
    const bluePlayers = (r.players || []).filter((p) => p.team === "blue" && !p.kicked);
    if (!continueSeries && (redPlayers.length < 1 || bluePlayers.length < 1)) {
      if (typeof window.showToast === "function") window.showToast("يجب وجود لاعب واحد على الأقل في كل فريق");
      return;
    }

    const st = window.state;
    st.presenterMode = true;
    st.config.redName = r.redName || "الفريق الأول";
    st.config.blueName = r.blueName || "الفريق الثاني";
    st.config.redColor = r.redColor || "purple";
    st.config.blueColor = r.blueColor || "lilac";
    st.config.redTone = r.redTone || "classic_low";
    st.config.blueTone = r.blueTone || "crystal_bell";
    st.config.boardSize = typeof window.normalizeBoardSize === "function" ? window.normalizeBoardSize(r.boardSize) : 5;
    st.config.totalRounds = Math.min(5, Math.max(1, Number(r.totalRounds) || 1));
    st.config.difficultyMode = r.difficultyMode || "progressive";
    st.config.selectedCategories = new Set(window.CATEGORIES || []);
    if (typeof window.applyTeamColorVars === "function") window.applyTeamColorVars();

    if (continueSeries) {
      st.round.current = Math.min(st.config.totalRounds, (Number(st.round.current) || 1) + 1);
      st.round.seriesFinished = false;
    } else {
      st.round = { current: 1, redWins: 0, blueWins: 0, seriesFinished: false };
      if (typeof window.clearUsedQuestionTracking === "function") window.clearUsedQuestionTracking();
    }

    st.board = window.createBoard(st.config.boardSize);
    st.winningPath = new Set();
    st.turn = (starterTurn === "red" || starterTurn === "blue")
      ? starterTurn
      : (st.round.current % 2 === 1 ? "red" : "blue");
    st.selectedCell = null;
    st.currentQuestion = null;
    st.renderedQuestionId = null;
    st.questionWords = [];
    st.revealedWordCount = 0;
    st.questionFullyRevealed = false;
    st.answerRevealed = false;
    st.winnerBuzzTeam = null;
    st.lockedOut = { red: false, blue: false };
    st.stats = { red: { correct: 0, buzzTimes: [], fouls: 0 }, blue: { correct: 0, buzzTimes: [], fouls: 0 } };
    st.phase = "pick_cell";
    st.paused = false;
    st.confettiActive = false;
    const confettiEl = document.getElementById("confettiCanvas");
    if (confettiEl) confettiEl.style.display = "none";
    document.getElementById("winModal")?.classList.add("hidden");
    document.getElementById("pauseModal")?.classList.add("hidden");
    st.matchStartedAt = Date.now();
    pb.privateQuestion = null;
    pb.lastBuzzTokenPlayed = "";
    pb.absentAnswerStartedKey = "";
    pb.absentAnswerStartedAtMs = 0;
    clearHostAsyncTimers();

    const serialized = serializeBoard();
    syncHostPayload({
      status: "playing",
      currentRound: st.round.current,
      redRoundWins: st.round.redWins,
      blueRoundWins: st.round.blueWins,
      turn: st.turn,
      boardLetters: serialized.letters,
      boardOwners: serialized.owners,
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
      matchStartedAtMs: st.matchStartedAt,
      hostReady: false,
    });
    saveHostPrivate(null);

    showHostGameScreen();
  }

  function serializeBoard() {
    const b = window.state.board || [];
    const size = b.length || Number(window.state.config.boardSize) || 5;
    const letters = [];
    const owners = [];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const cell = b[r] && b[r][c];
        letters.push(cell ? cell.letter : "أ");
        owners.push(cell && cell.owner ? cell.owner : "");
      }
    }
    return { letters, owners };
  }

  function showHostGameScreen() {
    if (typeof window.hideAllScreens === "function") window.hideAllScreens();
    const gScr = document.getElementById("gameScreen");
    if (gScr) {
      gScr.classList.remove("hidden");
      gScr.classList.add("presenter-mode", "presenter-buzzer-host");
    }
    document.body.classList.add("in-game-screen");
    if (typeof window.syncAndroidInGameScreen === "function") window.syncAndroidInGameScreen(true);
    if (typeof window.renderBoard === "function") window.renderBoard();
    if (typeof window.updateUI === "function") window.updateUI();
    renderHostBuzzerControls();
    window.scrollTo(0, 0);
    notifySessionSave();
  }

  function onHostCellClicked(r, c, options = {}) {
    if (!pb.active || !pb.isHost || !pb.room) return false;
    if (pb.room.status === "paused" || window.state.paused) return true;
    const st = window.state;
    const allowSwap = Boolean(options && options.allowSwap);
    if (!allowSwap && st.phase !== "pick_cell" && st.phase !== "resolved") return true;
    if (allowSwap && st.phase === "win") return true;
    const cell = st.board[r] && st.board[r][c];
    if (!cell || cell.owner !== null) {
      if (typeof window.showToast === "function") window.showToast("هذه الخلية محجوزة بالفعل!");
      return true;
    }

    clearHostAsyncTimers();
    if (typeof window.clearTimers === "function") window.clearTimers();

    const q = window.pickQuestionForLetter(cell.letter);
    const token = genBuzzToken();
    st.selectedCell = { r, c };
    st.currentQuestion = q;
    st.answerRevealed = true;
    st.winnerBuzzTeam = null;
    st.lockedOut = { red: false, blue: false };
    st.phase = "question";
    pb.privateQuestion = q;
    pb.lastBuzzTokenPlayed = "";

    if (typeof window.renderQuestionWords === "function") {
      window.renderQuestionWords(q.question, q.question.trim().split(/\s+/).length);
    }
    if (typeof window.revealAllQuestionWords === "function") window.revealAllQuestionWords();

    const isAbsent = pb.room.presenceMode === "absent";
    const syncPayload = {
      selectedR: r,
      selectedC: c,
      questionState: "reading",
      buzzToken: token,
      questionLetter: String(q.letter || cell.letter),
      questionType: String(q.type || "مباشر"),
      // Critical privacy rule: NEVER send question text in "حاضر" mode
      publicQuestionText: isAbsent ? String(q.question || "").slice(0, 400) : "",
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
    };
    if (options && options.syncBoardLetters) {
      syncPayload.boardLetters = serializeBoard().letters;
    }
    syncHostPayload(syncPayload);
    saveHostPrivate(q);

    if (typeof window.renderBoard === "function") window.renderBoard();
    if (typeof window.updateUI === "function") window.updateUI();
    renderHostBuzzerControls();
    if (options && options.toastMsg && typeof window.showToast === "function") {
      window.showToast(options.toastMsg);
    }

    if (pb.room.autoOpenBuzzer) {
      const delayMs = isAbsent ? 2000 : 1200;
      pb.autoOpenTimeoutId = setTimeout(() => {
        if (pb.active && pb.isHost && pb.room && pb.room.status === "playing" && pb.room.questionState === "reading") {
          hostOpenBuzzerNow();
        }
      }, delayMs);
    }
    return true;
  }

  function hostOpenBuzzerNow() {
    if (!pb.active || !pb.isHost || !pb.room) return;
    clearHostAsyncTimers();
    const now = Date.now();
    window.state.phase = "buzz_open";
    window.state.winnerBuzzTeam = null;
    syncHostPayload({
      questionState: "buzz_open",
      revealedAnswer: "",
      revealedSubmittedAnswer: "",
      revealedSubmittedName: "",
      buzzOpenedAtMs: now,
      answerDeadlineMs: 0,
      firstBuzzUid: "",
      firstBuzzName: "",
      firstBuzzTeam: "",
      firstBuzzAtMs: 0,
    });
    try { window.SoundFX.buzzOpen(); } catch (_) {}
    if (typeof window.updateUI === "function") window.updateUI();
    renderHostBuzzerControls();
  }

  function hostReopenBuzzerForAll() {
    if (!pb.active || !pb.isHost || !pb.room) return;
    if (!window.state.selectedCell) return;
    clearHostAsyncTimers();
    const token = genBuzzToken();
    window.state.lockedOut = { red: false, blue: false };
    window.state.winnerBuzzTeam = null;
    window.state.phase = "buzz_open";
    pb.lastBuzzTokenPlayed = "";
    pb.absentAnswerStartedKey = "";
    pb.absentAnswerStartedAtMs = 0;
    syncHostPayload({
      questionState: "buzz_open",
      buzzToken: token,
      revealedAnswer: "",
      revealedSubmittedAnswer: "",
      revealedSubmittedName: "",
      lockedRed: false,
      lockedBlue: false,
      firstBuzzUid: "",
      firstBuzzName: "",
      firstBuzzTeam: "",
      firstBuzzAtMs: 0,
      buzzOpenedAtMs: Date.now(),
      answerDeadlineMs: 0,
    });
    try { window.SoundFX.buzzOpen(); } catch (_) {}
    if (typeof window.updateUI === "function") window.updateUI();
    renderHostBuzzerControls();
  }

  function hostJudgeCorrect() {
    if (!pb.active || !pb.isHost || !pb.room) return;
    const st = window.state;
    const team = pb.room.firstBuzzTeam === "blue" ? "blue" : (pb.room.firstBuzzTeam === "red" ? "red" : "");
    if (!team || !st.selectedCell) return;

    clearHostAsyncTimers();
    try { window.SoundFX.correct(); } catch (_) {}
    st.stats[team].correct += 1;
    const { r, c } = st.selectedCell;
    st.board[r][c].owner = team;
    st.answerRevealed = true;

    const isAbsent = pb.room.presenceMode === "absent";
    const qAnswer = (pb.privateQuestion && pb.privateQuestion.answer) || (st.currentQuestion && st.currentQuestion.answer) || "";
    const subAns = (pb.room.latestSubmission && pb.room.latestSubmission.answerText) || "";
    const subName = pb.room.firstBuzzName || "";
    const serialized = serializeBoard();

    const winPath = window.checkWinBFS(st.board, team);
    if (winPath) {
      st.winningPath = new Set(winPath);
      st.phase = "win";
      const totalRounds = Math.min(5, Math.max(1, Number(st.config.totalRounds) || 1));
      st.round.redWins = Math.min(5, (Number(st.round.redWins) || 0) + (team === "red" ? 1 : 0));
      st.round.blueWins = Math.min(5, (Number(st.round.blueWins) || 0) + (team === "blue" ? 1 : 0));
      st.round.seriesFinished = st.round.current >= totalRounds;
      syncHostPayload({
        boardOwners: serialized.owners,
        questionState: "win",
        revealedAnswer: isAbsent ? qAnswer.slice(0, 160) : "",
        revealedSubmittedAnswer: isAbsent ? subAns.slice(0, 60) : "",
        revealedSubmittedName: isAbsent ? subName.slice(0, 20) : "",
        redCorrect: st.stats.red.correct,
        blueCorrect: st.stats.blue.correct,
        redRoundWins: st.round.redWins,
        blueRoundWins: st.round.blueWins,
        winnerTeam: team,
        winningPath: Array.from(winPath),
      });
      try { window.SoundFX.win(); } catch (_) {}
      if (typeof window.updateUI === "function") window.updateUI();
      if (typeof window.showWinCelebration === "function") window.showWinCelebration(team);
      return;
    }

    st.turn = team === "red" ? "blue" : "red";
    st.phase = "resolved";
    syncHostPayload({
      turn: st.turn,
      boardOwners: serialized.owners,
      questionState: "resolved",
      revealedAnswer: isAbsent ? qAnswer.slice(0, 160) : "",
      revealedSubmittedAnswer: isAbsent ? subAns.slice(0, 60) : "",
      revealedSubmittedName: isAbsent ? subName.slice(0, 20) : "",
      redCorrect: st.stats.red.correct,
      blueCorrect: st.stats.blue.correct,
    });
    if (typeof window.renderBoard === "function") window.renderBoard();
    if (typeof window.updateUI === "function") window.updateUI();
    renderHostBuzzerControls();
  }

  function hostJudgeWrong(fromTimeout = false) {
    if (!pb.active || !pb.isHost || !pb.room) return;
    const st = window.state;
    const team = pb.room.firstBuzzTeam === "blue" ? "blue" : (pb.room.firstBuzzTeam === "red" ? "red" : "");
    if (!team) return;

    clearHostAsyncTimers();
    try { window.SoundFX.wrong(); } catch (_) {}

    const nextLockedRed = Boolean(pb.room.lockedRed) || team === "red";
    const nextLockedBlue = Boolean(pb.room.lockedBlue) || team === "blue";
    st.lockedOut = { red: nextLockedRed, blue: nextLockedBlue };
    st.winnerBuzzTeam = null;

    const isAbsent = pb.room.presenceMode === "absent";
    const otherLocked = team === "red" ? nextLockedBlue : nextLockedRed;
    const qAnswer = (pb.privateQuestion && pb.privateQuestion.answer) || (st.currentQuestion && st.currentQuestion.answer) || "";
    const subAns = (pb.room.latestSubmission && pb.room.latestSubmission.answerText) || (fromTimeout ? "(انتهى الوقت)" : "");
    const subName = pb.room.firstBuzzName || "";

    if (!otherLocked) {
      // Other team still gets a chance! Re-open buzzer for remaining team
      st.phase = "buzz_open";
      const nextToken = genBuzzToken();
      syncHostPayload({
        questionState: "buzz_open",
        buzzToken: nextToken,
        revealedAnswer: "",
        revealedSubmittedAnswer: "",
        revealedSubmittedName: "",
        lockedRed: nextLockedRed,
        lockedBlue: nextLockedBlue,
        firstBuzzUid: "",
        firstBuzzName: "",
        firstBuzzTeam: "",
        firstBuzzAtMs: 0,
        buzzOpenedAtMs: Date.now(),
        answerDeadlineMs: 0,
      });
      if (typeof window.showToast === "function") {
        window.showToast(fromTimeout ? "انتهى وقت الإجابة — الفرصة للفريق الآخر" : "إجابة خاطئة — أُقفل جرس الفريق والفرصة للفريق الآخر");
      }
      try { window.SoundFX.buzzOpen(); } catch (_) {}
    } else {
      // Both teams locked out -> resolved without owner, reveal answer & submission only in absent mode
      st.phase = "resolved";
      st.turn = st.turn === "red" ? "blue" : "red";
      syncHostPayload({
        turn: st.turn,
        questionState: "resolved",
        lockedRed: true,
        lockedBlue: true,
        revealedAnswer: isAbsent ? qAnswer.slice(0, 160) : "",
        revealedSubmittedAnswer: isAbsent ? subAns.slice(0, 60) : "",
        revealedSubmittedName: isAbsent ? subName.slice(0, 20) : "",
      });
      if (typeof window.showToast === "function") {
        window.showToast("أخطأ الفريقان! اضغط «استبدال السؤال» لطرح سؤال جديد");
      }
    }

    if (typeof window.updateUI === "function") window.updateUI();
    renderHostBuzzerControls();
  }

  function getHostSelectedCoords() {
    if (window.state.selectedCell && Number.isInteger(window.state.selectedCell.r) && Number.isInteger(window.state.selectedCell.c)) {
      return window.state.selectedCell;
    }
    if (pb.room && pb.room.selectedR >= 0 && pb.room.selectedC >= 0) {
      return { r: pb.room.selectedR, c: pb.room.selectedC };
    }
    return null;
  }

  function hostSwapQuestion() {
    if (!pb.active || !pb.isHost || !pb.room) return;
    if (pb.room.status === "paused" || window.state.paused) return;
    const coords = getHostSelectedCoords();
    if (!coords) return;
    onHostCellClicked(coords.r, coords.c, {
      allowSwap: true,
      toastMsg: "تم استبدال السؤال بنفس الحرف",
    });
  }

  function hostReplaceLetter() {
    if (!pb.active || !pb.isHost || !pb.room) return;
    if (pb.room.status === "paused" || window.state.paused) return;
    const coords = getHostSelectedCoords();
    if (!coords) return;
    const cell = window.state.board[coords.r] && window.state.board[coords.r][coords.c];
    if (!cell || cell.owner !== null) {
      if (typeof window.showToast === "function") window.showToast("هذه الخلية محجوزة بالفعل!");
      return;
    }
    const newLetter = typeof window.pickReplacementLetterForCell === "function"
      ? window.pickReplacementLetterForCell(coords.r, coords.c)
      : "";
    if (!newLetter) return;
    onHostCellClicked(coords.r, coords.c, {
      allowSwap: true,
      syncBoardLetters: true,
      toastMsg: `تم استبدال الحرف إلى (${newLetter}) وتحديث السؤال`,
    });
  }

  function hostCancelQuestion() {
    hostNextCellTurn({ toastMsg: "تم إلغاء السؤال — اختر خلية من اللوحة" });
  }

  function hostNextCellTurn(options = {}) {
    if (!pb.active || !pb.isHost || !pb.room) return;
    clearHostAsyncTimers();
    const st = window.state;
    st.selectedCell = null;
    st.currentQuestion = null;
    st.renderedQuestionId = null;
    st.questionWords = [];
    st.revealedWordCount = 0;
    st.questionFullyRevealed = false;
    st.winnerBuzzTeam = null;
    st.lockedOut = { red: false, blue: false };
    st.phase = "pick_cell";
    pb.privateQuestion = null;
    syncHostPayload({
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
    });
    saveHostPrivate(null);
    if (typeof window.renderBoard === "function") window.renderBoard();
    if (typeof window.updateUI === "function") window.updateUI();
    renderHostBuzzerControls();
    if (options && options.toastMsg && typeof window.showToast === "function") {
      window.showToast(options.toastMsg);
    }
  }

  function hostToggleMidGameJoin() {
    if (!pb.active || !pb.isHost || !pb.room) return;
    const next = !pb.room.allowMidGameJoin;
    syncHostPayload({ allowMidGameJoin: next });
    if (typeof window.showToast === "function") {
      window.showToast(next ? "تم فتح الانضمام المتأخر للمقاعد الشاغرة" : "تم إغلاق الانضمام أثناء اللعب");
    }
  }

  function hostToggleFoulPenalty() {
    if (!pb.active || !pb.isHost || !pb.room) return;
    const next = !pb.room.foulPenaltyEnabled;
    syncHostPayload({ foulPenaltyEnabled: next });
    if (typeof window.showToast === "function") {
      window.showToast(next ? "تم تفعيل قفل الضغط المبكر" : "تم إيقاف قفل الضغط المبكر");
    }
  }

  function hostTogglePause(paused) {
    if (!pb.active || !pb.isHost || !pb.room) return;
    clearHostAsyncTimers();
    syncHostPayload({ status: paused ? "paused" : "playing" });
  }

  function renderHostBuzzerControls() {
    const r = pb.room;
    const hostHostBox = document.getElementById("presenterBuzzerHostControls");
    const buzzBanner = document.getElementById("hostBuzzBanner");
    const subBox = document.getElementById("hostSubmissionBox");
    if (!pb.active || !pb.isHost || !r) {
      if (hostHostBox) hostHostBox.classList.add("hidden");
      if (buzzBanner) buzzBanner.classList.add("hidden");
      if (subBox) subBox.classList.add("hidden");
      return;
    }

    if (hostHostBox) hostHostBox.classList.remove("hidden");

    const qState = r.questionState || "pick_cell";
    const hasWinner = Boolean(r.firstBuzzUid);
    const selCoords = getHostSelectedCoords();
    const selCell = selCoords && window.state.board[selCoords.r] && window.state.board[selCoords.r][selCoords.c];
    const hasUnownedCell = Boolean(selCell && selCell.owner === null);
    const btnOpen = document.getElementById("btnPBOpenBuzz");
    const btnReopenAll = document.getElementById("btnPBReopenAllBuzz");
    const btnCorrect = document.getElementById("btnPBJudgeCorrect");
    const btnWrong = document.getElementById("btnPBJudgeWrong");
    const btnSwap = document.getElementById("btnPBSwapQ");
    const btnReplaceLetter = document.getElementById("btnPBReplaceLetter");
    const btnCancelQ = document.getElementById("btnPBCancelQ");
    const btnNext = document.getElementById("btnPBNextTurn");
    const btnMidJoin = document.getElementById("btnPBToggleMidJoin");
    const btnFoul = document.getElementById("btnPBToggleFoul");
    const countChip = document.getElementById("pbHostPlayersCount");

    if (btnOpen) btnOpen.classList.toggle("hidden", !(qState === "reading"));
    if (btnReopenAll) btnReopenAll.classList.toggle("hidden", !hasUnownedCell || qState === "pick_cell" || qState === "win");
    if (btnCorrect) btnCorrect.classList.toggle("hidden", !hasWinner || qState !== "answering");
    if (btnWrong) btnWrong.classList.toggle("hidden", !hasWinner || qState !== "answering");
    const bothLockedResolved = Boolean(qState === "resolved" && r.lockedRed && r.lockedBlue && hasUnownedCell);
    if (btnSwap) {
      btnSwap.classList.toggle("hidden", !hasUnownedCell || qState === "pick_cell" || qState === "win");
      btnSwap.classList.toggle("btn-warn", bothLockedResolved);
      btnSwap.classList.toggle("pb-swap-highlight", bothLockedResolved);
    }
    if (btnReplaceLetter) btnReplaceLetter.classList.toggle("hidden", !hasUnownedCell || qState === "pick_cell" || qState === "win");
    if (btnCancelQ) btnCancelQ.classList.toggle("hidden", !hasUnownedCell || qState === "pick_cell" || qState === "resolved" || qState === "win");
    if (btnNext) btnNext.classList.toggle("hidden", !(qState === "resolved"));

    const redCount = (r.players || []).filter((p) => p.team === "red" && !p.kicked).length;
    const blueCount = (r.players || []).filter((p) => p.team === "blue" && !p.kicked).length;
    const openSeats = Math.max(0, 6 - (redCount + blueCount));
    if (countChip) {
      countChip.textContent = `▲ ${redCount}/3 • ◆ ${blueCount}/3`;
    }
    if (btnMidJoin) {
      btnMidJoin.disabled = openSeats === 0 && !r.allowMidGameJoin;
      btnMidJoin.textContent = r.allowMidGameJoin ? "الانضمام: مفتوح" : "الانضمام: مغلق";
      btnMidJoin.classList.toggle("active", Boolean(r.allowMidGameJoin));
    }
    if (btnFoul) {
      btnFoul.textContent = r.foulPenaltyEnabled ? "الضغط المبكر: مفعّل" : "الضغط المبكر: معطّل";
      btnFoul.classList.toggle("active", Boolean(r.foulPenaltyEnabled));
    }

    // Large Buzz Banner
    if (buzzBanner) {
      const showBuzz = Boolean(hasWinner && qState === "answering");
      buzzBanner.classList.toggle("hidden", !showBuzz);
      if (showBuzz) {
        const teamKey = r.firstBuzzTeam === "blue" ? "blue" : "red";
        const colorKey = teamKey === "red" ? (r.redColor || "purple") : (r.blueColor || "lilac");
        const col = window.TEAM_COLORS[colorKey] || window.TEAM_COLORS.orange;
        const mainColor = (window.state.theme === "dark" && col.darkMain) ? col.darkMain : col.main;
        const onFill = col.isLight ? "#1B2A41" : "#FFFFFF";
        const teamName = teamKey === "red" ? (r.redName || "الفريق الأول") : (r.blueName || "الفريق الثاني");
        const symbol = teamKey === "red" ? "▲" : "◆";
        buzzBanner.style.background = mainColor;
        buzzBanner.style.color = onFill;
        const bNameEl = document.getElementById("hostBuzzPlayerName");
        const bTeamEl = document.getElementById("hostBuzzTeamName");
        if (bNameEl) bNameEl.textContent = `ضغط الجرس: ${r.firstBuzzName || "لاعب"}`;
        if (bTeamEl) bTeamEl.textContent = `${symbol} ${teamName}`;
      }
    }

    // Absent mode submission preview & auto-suggestion highlight on "صح"
    if (btnCorrect) btnCorrect.classList.remove("pb-suggested-correct");
    if (subBox) {
      const sub = r.latestSubmission;
      const showSub = Boolean(r.presenceMode === "absent" && hasWinner && qState === "answering");
      subBox.classList.toggle("hidden", !showSub);
      if (showSub) {
        const subTextEl = document.getElementById("hostSubmissionText");
        const subSuggestEl = document.getElementById("hostSubmissionSuggestBadge");
        if (sub && sub.answerText) {
          if (subTextEl) subTextEl.textContent = `إجابة ${sub.playerName || r.firstBuzzName}: «${sub.answerText}»`;
          const matched = isAnswerMatchSuggested(sub.answerText, pb.privateQuestion || window.state.currentQuestion);
          if (subSuggestEl) {
            subSuggestEl.classList.toggle("hidden", !matched);
            subSuggestEl.textContent = matched ? "اقتراح: مطابقة للإجابة الصحيحة ✓" : "";
          }
          if (btnCorrect) btnCorrect.classList.toggle("pb-suggested-correct", matched);
        } else {
          if (subTextEl) subTextEl.textContent = `بانتظار إرسال ${r.firstBuzzName || "اللاعب"} لإجابته المكتوبة...`;
          if (subSuggestEl) subSuggestEl.classList.add("hidden");
        }
      }
    }
  }

  function startAbsentTimeoutMonitor() {
    const r = pb.room;
    if (!pb.active || !pb.isHost || !r || r.presenceMode !== "absent" || r.questionState !== "answering" || !r.firstBuzzUid) {
      clearInterval(pb.absentTimeoutCheckId);
      pb.absentTimeoutCheckId = null;
      return;
    }
    if (pb.absentTimeoutCheckId) return;
    pb.absentTimeoutCheckId = setInterval(() => {
      const cur = pb.room;
      if (!pb.active || !pb.isHost || !cur || cur.questionState !== "answering" || !cur.firstBuzzUid) {
        clearInterval(pb.absentTimeoutCheckId);
        pb.absentTimeoutCheckId = null;
        return;
      }
      if (cur.latestSubmission && cur.latestSubmission.buzzToken === cur.buzzToken && cur.latestSubmission.answerText) {
        clearInterval(pb.absentTimeoutCheckId);
        pb.absentTimeoutCheckId = null;
        return;
      }
      const startAt = Number(pb.absentAnswerStartedAtMs) || 0;
      if (startAt > 0 && Date.now() - startAt >= 16500) {
        clearInterval(pb.absentTimeoutCheckId);
        pb.absentTimeoutCheckId = null;
        hostJudgeWrong(true);
      }
    }, 500);
  }

  function startPlayerHeartbeatAndTicker() {
    if (!pb.heartbeatIntervalId) {
      const b = bridge();
      if (b && typeof b.updatePresenterPresence === "function") {
        try { b.updatePresenterPresence(true, -1); } catch (_) {}
      }
      pb.heartbeatIntervalId = setInterval(() => {
        if (!pb.active || pb.isHost || !pb.room) return;
        const br = bridge();
        if (br && typeof br.updatePresenterPresence === "function") {
          try { br.updatePresenterPresence(true, -1); } catch (_) {}
        }
      }, 25000);
    }
    if (!pb.playerTimerIntervalId) {
      pb.playerTimerIntervalId = setInterval(() => {
        if (!pb.active || pb.isHost || !pb.room) return;
        updatePlayerCountdownDOM();
      }, 250);
    }
  }

  function updatePlayerCountdownDOM() {
    const r = pb.room;
    if (!r) return;
    const timerEl = document.getElementById("playerAbsentTimerBadge");
    const submitBtn = document.getElementById("btnPlayerSubmitAnswer");
    const ansInput = document.getElementById("playerAbsentAnswerInput");
    const wonByMe = r.questionState === "answering" && r.firstBuzzUid && r.firstBuzzUid === r.myUid;
    if (!timerEl) return;

    if (r.presenceMode === "absent" && wonByMe && pb.submittedForToken !== r.buzzToken) {
      const wonKey = `${r.buzzToken || ""}_${r.firstBuzzUid || ""}`;
      if (pb.wonCountdownKey !== wonKey) {
        pb.wonCountdownKey = wonKey;
        pb.wonCountdownDeadlineMs = Date.now() + 15000;
      }
      const deadline = pb.wonCountdownDeadlineMs;
      const remSec = deadline > 0 ? Math.max(0, Math.ceil((deadline - Date.now()) / 1000)) : 15;
      timerEl.textContent = remSec > 0 ? `${remSec} ث` : "انتهى الوقت";
      timerEl.classList.toggle("urgent", remSec <= 5);
      if (remSec <= 0) {
        if (ansInput) ansInput.disabled = true;
        if (submitBtn) submitBtn.disabled = true;
      }
    } else {
      pb.wonCountdownKey = "";
      pb.wonCountdownDeadlineMs = 0;
      timerEl.textContent = "15 ث";
      timerEl.classList.remove("urgent");
    }
  }

  function renderPlayerScreenUI() {
    const r = pb.room;
    if (!r || r.isHost) return;

    const myNameEl = document.getElementById("playerTopName");
    const myTeamBadge = document.getElementById("playerTopTeamBadge");
    const scoreStrip = document.getElementById("playerScoreStrip");
    const hexSvg = document.getElementById("playerHexCellSvg");
    const qBox = document.getElementById("playerQuestionCard");
    const qTextEl = document.getElementById("playerQuestionText");
    const revealEl = document.getElementById("playerRevealBox");
    const ansWrap = document.getElementById("playerAbsentAnswerBox");
    const ansInput = document.getElementById("playerAbsentAnswerInput");
    const ansSubmitBtn = document.getElementById("btnPlayerSubmitAnswer");
    const buzzBtn = document.getElementById("playerBigBuzzerBtn");
    const buzzLabel = document.getElementById("playerBigBuzzerLabel");
    const buzzSub = document.getElementById("playerBigBuzzerSub");

    const myTeam = r.myTeam === "blue" ? "blue" : "red";
    const cKey = myTeam === "red" ? (r.redColor || "purple") : (r.blueColor || "lilac");
    const col = window.TEAM_COLORS[cKey] || window.TEAM_COLORS.orange;
    const isDark = window.state.theme === "dark";
    const teamColor = (isDark && col.darkMain) ? col.darkMain : col.main;
    const onFill = col.isLight ? "#1B2A41" : "#FFFFFF";
    const teamSymbol = myTeam === "red" ? "▲" : "◆";
    const myTeamName = myTeam === "red" ? (r.redName || "الفريق الأول") : (r.blueName || "الفريق الثاني");

    if (myNameEl) myNameEl.textContent = r.myName || "لاعب";
    if (myTeamBadge) {
      myTeamBadge.textContent = `${teamSymbol} ${myTeamName}`;
      myTeamBadge.style.background = teamColor;
      myTeamBadge.style.color = onFill;
    }
    if (scoreStrip) {
      const roundStr = (Number(r.totalRounds) || 1) > 1 ? ` • جولة ${r.currentRound || 1}/${r.totalRounds}` : "";
      scoreStrip.textContent = `▲ ${r.redName}: ${r.redCorrect || 0}   |   ◆ ${r.blueName}: ${r.blueCorrect || 0}${roundStr}`;
    }

    // Compact read-only synced hex game board ("خلية اللعب")
    renderPlayerBoardSvg(r);

    // Selected letter hex ("الحرف المختار")
    if (hexSvg) {
      const letter = r.questionLetter || "؟";
      hexSvg.innerHTML =
        `<polygon points="104,12 184,58 184,148 104,194 24,148 24,58" fill="${teamColor}" stroke="var(--ink)" stroke-width="5" stroke-linejoin="round"/>` +
        `<text x="104" y="54" text-anchor="middle" font-family="Cairo, sans-serif" font-size="18" font-weight="900" fill="${onFill}" opacity="0.92">${teamSymbol}</text>` +
        `<text x="104" y="130" text-anchor="middle" font-family="Cairo, sans-serif" font-size="72" font-weight="900" fill="${onFill}">${window.escapeHtml ? window.escapeHtml(letter) : letter}</text>`;
    }

    // Question / Reveal card (Privacy: question text NEVER rendered in "present" mode)
    const showQuestionBox = Boolean(r.presenceMode === "absent" && r.publicQuestionText && r.questionState !== "pick_cell");
    if (qBox) {
      qBox.classList.toggle("hidden", !showQuestionBox && !r.revealedAnswer);
    }
    if (qTextEl) {
      qTextEl.classList.toggle("hidden", !showQuestionBox);
      if (showQuestionBox) {
        qTextEl.textContent = r.publicQuestionText;
      } else {
        qTextEl.textContent = "";
      }
    }
    if (revealEl) {
      const showReveal = Boolean(r.revealedAnswer && (r.questionState === "resolved" || r.questionState === "win"));
      revealEl.classList.toggle("hidden", !showReveal);
      if (showReveal) {
        let txt = `الإجابة الصحيحة: ${r.revealedAnswer}`;
        if (r.revealedSubmittedAnswer) {
          txt += `\nإجابة ${r.revealedSubmittedName || "اللاعب"}: ${r.revealedSubmittedAnswer}`;
        }
        revealEl.textContent = txt;
      }
    }

    // Absent typed answer box for first buzzer
    const wonByMe = r.questionState === "answering" && r.firstBuzzUid && r.firstBuzzUid === r.myUid;
    const showAnsBox = Boolean(r.presenceMode === "absent" && wonByMe && r.status === "playing" && pb.submittedForToken !== r.buzzToken);
    if (ansWrap) {
      const wasHidden = ansWrap.classList.contains("hidden");
      ansWrap.classList.toggle("hidden", !showAnsBox);
      if (showAnsBox && wasHidden && ansInput) {
        ansInput.value = loadPlayerAbsentDraft(r.buzzToken) || "";
        ansInput.disabled = false;
        if (ansSubmitBtn) ansSubmitBtn.disabled = false;
        setTimeout(() => { try { ansInput.focus(); } catch (_) {} }, 40);
      }
      if (showAnsBox && ansInput && ansSubmitBtn) {
        ansInput.disabled = Boolean(pb.submittingAnswer);
        ansSubmitBtn.disabled = Boolean(pb.submittingAnswer);
      }
      updatePlayerCountdownDOM();
    }

    // Huge Buzzer Button States
    const teamLocked = myTeam === "red" ? Boolean(r.lockedRed) : Boolean(r.lockedBlue);
    const foulUntil = Math.max(pb.localFoulUntilMs || 0, Number(r.myFoulUntilMs) || 0);
    const isFouled = foulUntil > Date.now();
    const isPaused = r.status === "paused";
    const isWin = r.questionState === "win";
    const isBuzzOpen = r.status === "playing" && r.questionState === "buzz_open" && !teamLocked && !isFouled;

    let label = "انتظر السؤال";
    let sub = r.presenceMode === "absent" ? "سيظهر السؤال هنا فور اختيار الحرف" : "استمع للمقدّم عند ظهور السؤال";
    let stateClass = "wait";

    if (isPaused) {
      label = "اللعبة متوقفة";
      sub = "أوقف المقدّم اللعب مؤقتاً";
      stateClass = "paused";
    } else if (isWin) {
      const wName = r.winnerTeam === "blue" ? (r.blueName || "الفريق الثاني") : (r.redName || "الفريق الأول");
      label = "انتهت الجولة!";
      sub = `فاز ${wName}`;
      stateClass = "wait";
    } else if (teamLocked) {
      label = "أُقفل جرس فريقك لهذا السؤال";
      sub = "الفرصة الآن للفريق الآخر";
      stateClass = "locked";
    } else if (isFouled) {
      label = "انتظر السؤال";
      sub = "ضغط مبكر! مقفل لمدة ثانيتين";
      stateClass = "locked";
    } else if (wonByMe) {
      label = "سبقت! أجب الآن";
      sub = r.presenceMode === "absent"
        ? (pb.submittedForToken === r.buzzToken ? "تم إرسال إجابتك — بانتظار حكم المقدّم" : "اكتب إجابتك وأرسلها خلال 15 ثانية")
        : "أجب بصوتك مباشرة أمام المقدّم";
      stateClass = "winner";
    } else if (r.questionState === "answering" && r.firstBuzzUid) {
      label = `سبقك ${r.firstBuzzName || "لاعب"}`;
      sub = r.presenceMode === "absent" ? `يجيب ${r.firstBuzzName || "لاعب"} الآن...` : `يجيب ${r.firstBuzzName || "لاعب"} الآن`;
      stateClass = "other-won";
    } else if (isBuzzOpen) {
      label = "اضغط!";
      sub = "المس فوراً للحصول على الأسبقية";
      stateClass = "open";
    } else if (r.questionState === "reading") {
      label = "انتظر السؤال";
      sub = r.presenceMode === "absent" ? "اقرأ السؤال — يفتح الجرس تلقائياً..." : "استعد عند سماع السؤال...";
      stateClass = "wait";
    } else if (r.questionState === "resolved") {
      label = "انتظر السؤال";
      sub = "بانتظار اختيار الخلية التالية من المقدّم";
      stateClass = "wait";
    }

    if (buzzLabel) buzzLabel.textContent = label;
    if (buzzSub) buzzSub.textContent = sub;
    if (buzzBtn) {
      buzzBtn.className = `pb-big-buzzer pb-state-${stateClass}`;
      buzzBtn.style.background = isBuzzOpen || wonByMe ? teamColor : "";
      buzzBtn.style.color = isBuzzOpen || wonByMe ? onFill : "";
      buzzBtn.setAttribute("aria-disabled", String(!isBuzzOpen));
    }
  }

  function renderPlayerBoardSvg(r) {
    const svg = document.getElementById("playerBoardSvg");
    if (!svg || !r) return;
    const size = typeof window.normalizeBoardSize === "function"
      ? window.normalizeBoardSize(r.boardSize)
      : (Number(r.boardSize) || 5);
    const letters = Array.isArray(r.boardLetters) ? r.boardLetters : [];
    const owners = Array.isArray(r.boardOwners) ? r.boardOwners : [];
    if (letters.length < size * size) {
      svg.innerHTML = "";
      return;
    }

    const R = 30;
    const W = Math.sqrt(3) * R;
    const dy = 1.5 * R;
    const T = 16;
    const padX = 24;
    const padY = 22;
    const totalW = padX * 2 + (size > 1 ? (size + 0.5) * W : W);
    const totalH = padY * 2 + (size - 1) * dy + R * 2;
    svg.setAttribute("viewBox", `0 0 ${totalW.toFixed(1)} ${totalH.toFixed(1)}`);

    const cx0 = padX + W * 0.5;
    const cy0 = padY + R;
    const hexCenter = (row, col) => ({
      x: cx0 + col * W + (row % 2 === 1 ? W / 2 : 0),
      y: cy0 + row * dy,
    });
    const hexVertices = (cx, cy, rad) => {
      const pts = [];
      for (let k = 0; k < 6; k++) {
        const ang = (Math.PI / 180) * (60 * k - 30);
        pts.push({
          x: Number((cx + rad * Math.cos(ang)).toFixed(1)),
          y: Number((cy + rad * Math.sin(ang)).toFixed(1)),
        });
      }
      return pts;
    };
    const hexPts = (cx, cy, rad) => hexVertices(cx, cy, rad).map((p) => `${p.x},${p.y}`).join(" ");
    const toPts = (arr) => arr.map((p) => `${p.x},${p.y}`).join(" ");

    const c1 = window.TEAM_COLORS[r.redColor] || window.TEAM_COLORS.purple || window.TEAM_COLORS.orange;
    const c2 = window.TEAM_COLORS[r.blueColor] || window.TEAM_COLORS.lilac || window.TEAM_COLORS.blue;
    const isDark = window.state && window.state.theme === "dark";
    const inkColor = isDark ? "#F3EEE3" : "#1B2A41";
    const surfaceColor = isDark ? "#1F2740" : "#FFFFFF";
    const c1Main = (isDark && c1.darkMain) ? c1.darkMain : c1.main;
    const c2Main = (isDark && c2.darkMain) ? c2.darkMain : c2.main;
    const c1Text = c1.isLight ? "#1B2A41" : "#FFFFFF";
    const c2Text = c2.isLight ? "#1B2A41" : "#FFFFFF";

    const outerLeftX = Number((cx0 - W * 0.5 - T).toFixed(1));
    const outerRightX = Number((cx0 + (size > 1 ? size * W : W * 0.5) + T).toFixed(1));
    const outerTopY = Number((cy0 - R - T).toFixed(1));
    const outerBotY = Number((cy0 + (size - 1) * dy + R + T).toFixed(1));

    const topPts = [{ x: outerLeftX, y: outerTopY }, { x: outerRightX, y: outerTopY }];
    for (let col = size - 1; col >= 0; col--) {
      const ctr = hexCenter(0, col);
      const v = hexVertices(ctr.x, ctr.y, R);
      if (col === size - 1) topPts.push(v[0]);
      topPts.push(v[5], v[4]);
    }
    const botPts = [{ x: outerRightX, y: outerBotY }, { x: outerLeftX, y: outerBotY }];
    for (let col = 0; col < size; col++) {
      const ctr = hexCenter(size - 1, col);
      const v = hexVertices(ctr.x, ctr.y, R);
      if (col === 0) botPts.push(v[3]);
      botPts.push(v[2], v[1]);
    }
    const leftPts = [{ x: outerLeftX, y: outerBotY }, { x: outerLeftX, y: outerTopY }];
    for (let row = 0; row < size; row++) {
      const ctr = hexCenter(row, 0);
      const v = hexVertices(ctr.x, ctr.y, R);
      leftPts.push(v[4], v[3]);
    }
    const rightPts = [{ x: outerRightX, y: outerTopY }, { x: outerRightX, y: outerBotY }];
    for (let row = size - 1; row >= 0; row--) {
      const ctr = hexCenter(row, size - 1);
      const v = hexVertices(ctr.x, ctr.y, R);
      rightPts.push(v[1], v[0]);
    }

    let html = "";
    html += `<polygon points="${toPts(topPts)}" fill="${c1Main}" stroke="${inkColor}" stroke-width="1.8" stroke-linejoin="round"/>`;
    html += `<polygon points="${toPts(botPts)}" fill="${c1Main}" stroke="${inkColor}" stroke-width="1.8" stroke-linejoin="round"/>`;
    html += `<polygon points="${toPts(leftPts)}" fill="${c2Main}" stroke="${inkColor}" stroke-width="1.8" stroke-linejoin="round"/>`;
    html += `<polygon points="${toPts(rightPts)}" fill="${c2Main}" stroke="${inkColor}" stroke-width="1.8" stroke-linejoin="round"/>`;

    const midX = (outerLeftX + outerRightX) / 2;
    const midY = (outerTopY + outerBotY) / 2;
    html += `<text x="${midX.toFixed(1)}" y="${(outerTopY + 11).toFixed(1)}" text-anchor="middle" font-family="Cairo, sans-serif" font-size="10" font-weight="900" fill="${c1Text}">▲</text>`;
    html += `<text x="${midX.toFixed(1)}" y="${(outerBotY - 4).toFixed(1)}" text-anchor="middle" font-family="Cairo, sans-serif" font-size="10" font-weight="900" fill="${c1Text}">▲</text>`;
    html += `<text x="${(outerLeftX + 8).toFixed(1)}" y="${(midY + 4).toFixed(1)}" text-anchor="middle" font-family="Cairo, sans-serif" font-size="10" font-weight="900" fill="${c2Text}">◆</text>`;
    html += `<text x="${(outerRightX - 8).toFixed(1)}" y="${(midY + 4).toFixed(1)}" text-anchor="middle" font-family="Cairo, sans-serif" font-size="10" font-weight="900" fill="${c2Text}">◆</text>`;

    const winSet = new Set(Array.isArray(r.winningPath) ? r.winningPath : []);
    const esc = (s) => (window.escapeHtml ? window.escapeHtml(s) : String(s || "").replace(/[&<>"']/g, ""));
    const overlays = [];
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        const idx = row * size + col;
        const owner = owners[idx] === "red" ? "red" : (owners[idx] === "blue" ? "blue" : "");
        const letter = esc(letters[idx] || "أ");
        const { x, y } = hexCenter(row, col);
        const isSel = r.selectedR === row && r.selectedC === col;
        const isWon = winSet.has(`${row},${col}`);
        let fill = surfaceColor;
        let textColor = inkColor;
        if (owner === "red") { fill = c1Main; textColor = c1Text; }
        else if (owner === "blue") { fill = c2Main; textColor = c2Text; }
        else if (isSel) { fill = "#F6A04D"; textColor = "#1B2A41"; }

        html += `<polygon points="${hexPts(x, y, R)}" fill="${fill}" stroke="${inkColor}" stroke-width="1.6" stroke-linejoin="round"/>`;
        html += `<text x="${x.toFixed(1)}" y="${(y + 8).toFixed(1)}" text-anchor="middle" font-family="Cairo, sans-serif" font-size="${size >= 7 ? 19 : 23}" font-weight="900" fill="${textColor}">${letter}</text>`;
        if (isSel) {
          overlays.push(`<polygon points="${hexPts(x, y, R - 1.5)}" fill="none" stroke="${inkColor}" stroke-width="4" stroke-linejoin="round"/>`);
        } else if (isWon) {
          overlays.push(`<polygon points="${hexPts(x, y, R - 1.5)}" fill="none" stroke="#F6A04D" stroke-width="4" stroke-linejoin="round"/>`);
        }
      }
    }
    svg.innerHTML = html + overlays.join("");
  }

  function onPlayerBuzzerPointerDown(e) {
    if (e && e.preventDefault) e.preventDefault();
    const r = pb.room;
    if (!pb.active || !r || r.isHost || r.status !== "playing") return;
    const myTeam = r.myTeam === "blue" ? "blue" : "red";
    const teamLocked = myTeam === "red" ? Boolean(r.lockedRed) : Boolean(r.lockedBlue);
    if (teamLocked) return;

    const now = Date.now();
    const foulUntil = Math.max(pb.localFoulUntilMs || 0, Number(r.myFoulUntilMs) || 0);
    if (foulUntil > now) return;

    // Early press before buzzer opens -> ~2s foul lock if enabled
    if (r.questionState === "reading") {
      if (r.foulPenaltyEnabled) {
        const until = Math.max(Number(r.myFoulUntilMs) || 0, now + 2000);
        pb.localFoulUntilMs = until;
        try { window.SoundFX.wrong(); } catch (_) {}
        if (typeof window.triggerVibrate === "function") window.triggerVibrate(60);
        const br = bridge();
        if (br && typeof br.updatePresenterPresence === "function") {
          try { br.updatePresenterPresence(true, until); } catch (_) {}
        }
        clearTimeout(pb.foulRefreshTimeoutId);
        pb.foulRefreshTimeoutId = setTimeout(renderPlayerScreenUI, 2050);
        renderPlayerScreenUI();
      }
      return;
    }

    if (r.questionState !== "buzz_open") return;
    if (pb.pendingBuzzClaim) return;

    pb.pendingBuzzClaim = true;
    try {
      if (myTeam === "red") window.SoundFX.buzzRed();
      else window.SoundFX.buzzBlue();
    } catch (_) {}
    if (typeof window.triggerVibrate === "function") window.triggerVibrate(55);

    const br = bridge();
    if (br && typeof br.claimPresenterBuzz === "function") {
      try {
        br.claimPresenterBuzz(r.myName || "لاعب", myTeam);
      } catch (_) {
        pb.pendingBuzzClaim = false;
      }
    } else {
      pb.pendingBuzzClaim = false;
    }
  }

  function onPlayerSubmitAbsentAnswer() {
    const r = pb.room;
    if (!pb.active || !r || r.isHost || r.presenceMode !== "absent") return;
    if (r.questionState !== "answering" || r.firstBuzzUid !== r.myUid) return;
    if (pb.submittedForToken === r.buzzToken || pb.submittingAnswer) return;

    const input = document.getElementById("playerAbsentAnswerInput");
    const text = input ? input.value.trim().slice(0, 60) : "";
    if (!text) {
      if (typeof window.showToast === "function") window.showToast("اكتب إجابتك أولاً");
      return;
    }
    pb.submittingAnswer = true;
    renderPlayerScreenUI();
    const br = bridge();
    if (br && typeof br.submitPresenterAbsentAnswer === "function") {
      try {
        br.submitPresenterAbsentAnswer(r.buzzToken, r.myName || "لاعب", r.myTeam || "red", text);
      } catch (_) {
        pb.submittingAnswer = false;
        renderPlayerScreenUI();
      }
    } else {
      pb.submittingAnswer = false;
    }
  }

  function applyRemotePresenterState(payload) {
    if (!payload || typeof payload !== "object") return;
    const prevRoom = pb.room;
    pb.room = payload;

    const joinBtn = document.getElementById("btnPresenterJoinNow");
    if (joinBtn) {
      joinBtn.disabled = Boolean(payload.isLoading);
      joinBtn.textContent = payload.isLoading ? "جاري الانضمام..." : "انضم الآن";
    }
    const joinErr = document.getElementById("presenterJoinError");
    if (joinErr) {
      const msg = payload.error || "";
      joinErr.textContent = msg;
      joinErr.classList.toggle("hidden", !msg);
    }
    if (payload.error && (!prevRoom || prevRoom.error !== payload.error)) {
      if (typeof window.showToast === "function") window.showToast(payload.error);
    }
    if (pb.inBuzzerSetup) renderSetupDraftUI();

    if (payload.kicked) {
      leavePresenterRoomIfActive(false);
      if (typeof window.showToast === "function") window.showToast("تم استبعادك من الغرفة من قِبل المقدّم");
      if (typeof window.goToHome === "function") window.goToHome();
      return;
    }

    if (!payload.active) {
      if (payload.isLoading) {
        return;
      }
      const hadRoom = Boolean(pb.wasActiveHostOrPlayer);
      const wasCreating = Boolean(pb.creatingFromChoice);
      const amHost = Boolean(prevRoom && prevRoom.isHost);
      leavePresenterRoomIfActive(true);
      if (hadRoom || wasCreating) {
        if (typeof window.showToast === "function" && hadRoom) {
          window.showToast(amHost ? "تم إغلاق غرفة المقدّم" : "أغلق المقدّم الغرفة — يمكنك العودة للرئيسية");
        }
        if (typeof window.goToHome === "function") window.goToHome();
      }
      return;
    }

    pb.creatingFromChoice = false;
    pb.active = true;
    pb.isHost = Boolean(payload.isHost);
    pb.wasActiveHostOrPlayer = true;
    pb.inBuzzerSetup = false;
    clearPendingPresenterInvite();
    try {
      if (window.location && /^https?:$/i.test(window.location.protocol) && window.location.search.includes("p_room=")) {
        const cleaned = new URL(window.location.href);
        cleaned.searchParams.delete("p_room");
        window.history.replaceState({}, "", cleaned.pathname + cleaned.search + cleaned.hash);
      }
    } catch (_) {}

    const st = window.state;
    st.presenterMode = true;

    if (payload.isHost && pb.pendingHostSync) {
      const pend = pb.pendingHostSync;
      const remotePlayerClaimedBuzz = Boolean(
        payload.questionState === "answering" &&
        payload.firstBuzzUid &&
        (pend.buzzToken === undefined || payload.buzzToken === pend.buzzToken)
      );
      const matchesPending =
        (pend.status === undefined || payload.status === pend.status) &&
        (pend.questionState === undefined || payload.questionState === pend.questionState) &&
        (pend.buzzToken === undefined || payload.buzzToken === pend.buzzToken) &&
        (pend.hostReady === undefined || Boolean(payload.hostReady) === Boolean(pend.hostReady)) &&
        (pend.presenceMode === undefined || payload.presenceMode === pend.presenceMode) &&
        (pend.foulPenaltyEnabled === undefined || Boolean(payload.foulPenaltyEnabled) === Boolean(pend.foulPenaltyEnabled)) &&
        (pend.autoOpenBuzzer === undefined || Boolean(payload.autoOpenBuzzer) === Boolean(pend.autoOpenBuzzer));
      if (Date.now() > pend.expiresAtMs || remotePlayerClaimedBuzz || matchesPending) {
        pb.pendingHostSync = null;
      } else {
        return;
      }
    }

    st.config.redName = payload.redName || st.config.redName;
    st.config.blueName = payload.blueName || st.config.blueName;
    st.config.redColor = payload.redColor || st.config.redColor;
    st.config.blueColor = payload.blueColor || st.config.blueColor;
    st.config.redTone = payload.redTone || st.config.redTone;
    st.config.blueTone = payload.blueTone || st.config.blueTone;
    st.config.boardSize = typeof window.normalizeBoardSize === "function" ? window.normalizeBoardSize(payload.boardSize) : (Number(payload.boardSize) || 5);
    st.config.totalRounds = Math.min(5, Math.max(1, Number(payload.totalRounds) || 1));
    if (payload.difficultyMode) st.config.difficultyMode = payload.difficultyMode;
    if (typeof window.applyTeamColorVars === "function") window.applyTeamColorVars();

    if (payload.status === "lobby") {
      clearHostAsyncTimers();
      stopPlayerLoopTimers();
      pb.pendingBuzzClaim = false;
      pb.submittingAnswer = false;
      pb.submittedForToken = "";
      pb.localFoulUntilMs = 0;
      pb.wonCountdownKey = "";
      pb.wonCountdownDeadlineMs = 0;
      pb.lastBuzzTokenPlayed = "";
      pb.lastQuestionKey = "";
      pb.absentAnswerStartedKey = "";
      pb.absentAnswerStartedAtMs = 0;
      st.paused = false;
      st.confettiActive = false;
      const confettiEl = document.getElementById("confettiCanvas");
      if (confettiEl) confettiEl.style.display = "none";
      document.getElementById("winModal")?.classList.add("hidden");
      document.getElementById("pauseModal")?.classList.add("hidden");
      openLobbyScreen();
      return;
    }

    if (payload.status === "setup") {
      clearHostAsyncTimers();
      stopPlayerLoopTimers();
      pb.pendingBuzzClaim = false;
      pb.submittingAnswer = false;
      pb.submittedForToken = "";
      pb.localFoulUntilMs = 0;
      pb.wonCountdownKey = "";
      pb.wonCountdownDeadlineMs = 0;
      pb.lastBuzzTokenPlayed = "";
      pb.lastQuestionKey = "";
      pb.absentAnswerStartedKey = "";
      pb.absentAnswerStartedAtMs = 0;
      st.paused = false;
      st.confettiActive = false;
      const confettiEl = document.getElementById("confettiCanvas");
      if (confettiEl) confettiEl.style.display = "none";
      document.getElementById("winModal")?.classList.add("hidden");
      document.getElementById("pauseModal")?.classList.add("hidden");
      openSharedSetupScreen();
      return;
    }

    if (payload.isHost) {
      // Rebuild board from payload if needed (reconnection)
      const size = st.config.boardSize;
      if (Array.isArray(payload.boardLetters) && payload.boardLetters.length === size * size) {
        const owners = Array.isArray(payload.boardOwners) ? payload.boardOwners : [];
        const rebuilt = [];
        for (let rIdx = 0; rIdx < size; rIdx++) {
          const row = [];
          for (let cIdx = 0; cIdx < size; cIdx++) {
            const i = rIdx * size + cIdx;
            row.push({ r: rIdx, c: cIdx, letter: payload.boardLetters[i] || "أ", owner: owners[i] === "red" || owners[i] === "blue" ? owners[i] : null });
          }
          rebuilt.push(row);
        }
        st.board = rebuilt;
      }
      if (payload.questionState === "pick_cell") {
        pb.privateQuestion = null;
        st.currentQuestion = null;
      } else if (payload.hostPrivate && payload.hostPrivate.questionText) {
        pb.privateQuestion = {
          id: payload.hostPrivate.questionId,
          letter: payload.hostPrivate.questionLetter,
          type: payload.hostPrivate.questionType,
          question: payload.hostPrivate.questionText,
          answer: payload.hostPrivate.questionAnswer,
          alt: payload.hostPrivate.questionAlts || [],
        };
        st.currentQuestion = pb.privateQuestion;
      }
      st.turn = payload.turn === "blue" ? "blue" : "red";
      st.selectedCell = payload.selectedR >= 0 && payload.selectedC >= 0 ? { r: payload.selectedR, c: payload.selectedC } : null;
      st.lockedOut = { red: Boolean(payload.lockedRed), blue: Boolean(payload.lockedBlue) };
      st.stats.red.correct = Number(payload.redCorrect) || 0;
      st.stats.blue.correct = Number(payload.blueCorrect) || 0;
      st.round.current = Number(payload.currentRound) || 1;
      st.round.redWins = Number(payload.redRoundWins) || 0;
      st.round.blueWins = Number(payload.blueRoundWins) || 0;
      st.round.seriesFinished = Boolean(payload.questionState === "win" && st.round.current >= st.config.totalRounds);
      st.winningPath = new Set(Array.isArray(payload.winningPath) ? payload.winningPath : []);
      if (payload.matchStartedAtMs) st.matchStartedAt = Number(payload.matchStartedAtMs);
      st.paused = payload.status === "paused";
      st.phase =
        payload.questionState === "reading" ? "question" :
        payload.questionState === "buzz_open" ? "buzz_open" :
        payload.questionState === "answering" ? "answering" :
        payload.questionState === "resolved" ? "resolved" :
        payload.questionState === "win" ? "win" : "pick_cell";
      st.winnerBuzzTeam = payload.firstBuzzTeam === "blue" ? "blue" : (payload.firstBuzzTeam === "red" ? "red" : null);

      // Play short buzz chime once per winning buzzToken
      if (payload.questionState === "answering" && payload.firstBuzzUid && payload.buzzToken && pb.lastBuzzTokenPlayed !== payload.buzzToken + "_" + payload.firstBuzzUid) {
        pb.lastBuzzTokenPlayed = payload.buzzToken + "_" + payload.firstBuzzUid;
        try {
          if (payload.firstBuzzTeam === "blue") window.SoundFX.buzzBlue();
          else window.SoundFX.buzzRed();
        } catch (_) {}
      }

      if (payload.questionState === "reading" && payload.status === "playing" && payload.autoOpenBuzzer && !pb.autoOpenTimeoutId) {
        const delayMs = payload.presenceMode === "absent" ? 1500 : 1000;
        pb.autoOpenTimeoutId = setTimeout(() => {
          if (pb.active && pb.isHost && pb.room && pb.room.status === "playing" && pb.room.questionState === "reading") {
            hostOpenBuzzerNow();
          }
        }, delayMs);
      } else if (payload.questionState !== "reading" && pb.autoOpenTimeoutId) {
        clearTimeout(pb.autoOpenTimeoutId);
        pb.autoOpenTimeoutId = null;
      }

      if (payload.questionState === "answering" && payload.presenceMode === "absent" && payload.firstBuzzUid) {
        const ansKey = `${payload.buzzToken || ""}_${payload.firstBuzzUid || ""}`;
        if (pb.absentAnswerStartedKey !== ansKey) {
          pb.absentAnswerStartedKey = ansKey;
          pb.absentAnswerStartedAtMs = Date.now();
        }
        startAbsentTimeoutMonitor();
      } else {
        pb.absentAnswerStartedKey = "";
        pb.absentAnswerStartedAtMs = 0;
        clearInterval(pb.absentTimeoutCheckId);
        pb.absentTimeoutCheckId = null;
      }

      const wasGameHidden = document.getElementById("gameScreen").classList.contains("hidden");
      if (wasGameHidden) {
        showHostGameScreen();
      } else {
        if (typeof window.renderBoard === "function") window.renderBoard();
        if (typeof window.updateUI === "function") window.updateUI();
        renderHostBuzzerControls();
      }
      if (payload.questionState === "win" && (!prevRoom || prevRoom.questionState !== "win") && typeof window.showWinCelebration === "function") {
        window.showWinCelebration(payload.winnerTeam === "blue" ? "blue" : "red", { fromRestore: true });
      }
    } else {
      // Player client
      const curQKey = `${payload.buzzToken}_${payload.questionState}`;
      if (payload.questionState === "buzz_open" && pb.lastQuestionKey !== curQKey) {
        pb.lastQuestionKey = curQKey;
        try { window.SoundFX.buzzOpen(); } catch (_) {}
      } else {
        pb.lastQuestionKey = curQKey;
      }
      openPlayerScreen();
    }
  }

  function bindPresenterEvents() {
    const byId = (id) => document.getElementById(id);

    byId("btnChoosePresenterBuzzer")?.addEventListener("click", startBuzzerSetupFromChoice);
    byId("btnChoosePresenterNoBuzzer")?.addEventListener("click", startLegacyNoBuzzerFromChoice);
    byId("btnOpenPresenterJoinFromChoice")?.addEventListener("click", () => openJoinScreen(""));
    byId("btnClosePresenterChoice")?.addEventListener("click", closeChoiceModal);

    // Setup segmented toggles for buzzer setup (pre-room draft OR live shared setup by host)
    ["presenterPresenceGroup", "presenterFoulGroup", "presenterAutoOpenGroup"].forEach((gId) => {
      const g = byId(gId);
      if (!g) return;
      g.querySelectorAll(".seg-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          if (isSharedSetup() && !pb.isHost) {
            if (typeof window.showToast === "function") window.showToast("يتحكم المقدّم في إعدادات وضع المقدّم");
            return;
          }
          g.querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
          btn.classList.add("active");
          const v = btn.dataset.val;
          if (isSharedSetup() && pb.isHost) {
            if (gId === "presenterPresenceGroup") syncHostPayload({ presenceMode: v === "absent" ? "absent" : "present" });
            else if (gId === "presenterFoulGroup") syncHostPayload({ foulPenaltyEnabled: v === "on" });
            else if (gId === "presenterAutoOpenGroup") syncHostPayload({ autoOpenBuzzer: v === "auto" });
          } else {
            if (gId === "presenterPresenceGroup") pb.setupDraft.presenceMode = v === "absent" ? "absent" : "present";
            else if (gId === "presenterFoulGroup") pb.setupDraft.foulPenaltyEnabled = v === "on";
            else if (gId === "presenterAutoOpenGroup") pb.setupDraft.autoOpenBuzzer = v === "auto";
          }
          notifySessionSave();
        });
      });
    });

    // Lobby controls: Host presses "ابدأ" to enter shared setup
    byId("btnPresenterLobbyStart")?.addEventListener("click", enterSetupFromLobby);
    byId("btnLeavePresenterLobby")?.addEventListener("click", () => {
      leavePresenterRoomIfActive(false);
      if (typeof window.goToHome === "function") window.goToHome();
    });
    byId("btnCopyPresenterCode")?.addEventListener("click", () => {
      const code = pb.room?.roomCode || "";
      if (!code) return;
      const b = bridge();
      if (b && typeof b.copyToClipboard === "function") b.copyToClipboard(code);
      else if (navigator.clipboard) navigator.clipboard.writeText(code).catch(() => {});
      if (typeof window.showToast === "function") window.showToast(`تم نسخ رمز الغرفة: ${code}`);
    });
    byId("btnCopyPresenterLink")?.addEventListener("click", () => {
      const link = pb.room?.shareLink || "";
      if (!link) return;
      const b = bridge();
      if (b && typeof b.copyToClipboard === "function") b.copyToClipboard(link);
      else if (navigator.clipboard) navigator.clipboard.writeText(link).catch(() => {});
      if (typeof window.showToast === "function") window.showToast("تم نسخ رابط دعوة المقدّم");
    });
    byId("btnSharePresenterInvite")?.addEventListener("click", () => {
      const r = pb.room;
      if (!r || !r.roomCode) return;
      const text = `انضم الآن لغرفة مقدّم خلية الحروف!\nالرمز: ${r.roomCode}\nالرابط: ${r.shareLink || r.deepLink}`;
      const b = bridge();
      if (b && !b.isWebBridge && typeof b.shareText === "function") {
        b.shareText(`غرفة خلية الحروف (${r.roomCode})`, text);
      } else if (navigator.share) {
        navigator.share({ title: `خلية الحروف (${r.roomCode})`, text, url: r.shareLink || undefined }).catch(() => {});
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(text).then(() => window.showToast && window.showToast("تم نسخ الدعوة"));
      }
    });

    // Join screen
    byId("btnBackHomeFromPresenterJoin")?.addEventListener("click", () => {
      clearPendingPresenterInvite();
      if (typeof window.goToHome === "function") window.goToHome();
    });
    byId("presenterJoinCodeInput")?.addEventListener("input", notifySessionSave);
    byId("presenterJoinNameInput")?.addEventListener("input", notifySessionSave);
    byId("presenterJoinTeamGroup")?.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        byId("presenterJoinTeamGroup").querySelectorAll(".seg-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        notifySessionSave();
      });
    });
    byId("btnPresenterJoinNow")?.addEventListener("click", () => {
      const rawCode = (byId("presenterJoinCodeInput")?.value || "").trim();
      const rawName = (byId("presenterJoinNameInput")?.value || "").trim().replace(/\s+/g, " ");
      const code = extractPresenterCode(rawCode);
      const errBox = byId("presenterJoinError");
      const showJoinErr = (m) => {
        if (errBox) { errBox.textContent = m; errBox.classList.remove("hidden"); }
        if (typeof window.showToast === "function") window.showToast(m);
      };
      if (!code) { showJoinErr("أدخل رمز غرفة صحيح مكوّن من 6 أحرف"); return; }
      if (rawName.length < 2 || rawName.length > 20 || !/^[\p{Script=Arabic}a-zA-Z0-9 _-]+$/u.test(rawName) || !/[\p{Script=Arabic}a-zA-Z0-9]/u.test(rawName)) {
        showJoinErr("يجب أن يكون اسمك بين حرفين و20 حرفاً بدون رموز غريبة");
        return;
      }
      if (errBox) errBox.classList.add("hidden");
      const activeTeamBtn = byId("presenterJoinTeamGroup")?.querySelector(".seg-btn.active");
      const prefTeam = activeTeamBtn ? (activeTeamBtn.dataset.val || "auto") : "auto";
      savePendingPresenterInvite(code);
      notifySessionSave();
      const b = bridge();
      if (b && typeof b.joinPresenterRoom === "function") {
        b.joinPresenterRoom(code, rawName, prefTeam);
      } else {
        showJoinErr("الانضمام للغرف متاح عند الاتصال بالشبكة");
      }
    });

    // Host gameplay buttons
    byId("btnPBOpenBuzz")?.addEventListener("click", hostOpenBuzzerNow);
    byId("btnPBReopenAllBuzz")?.addEventListener("click", hostReopenBuzzerForAll);
    byId("btnPBJudgeCorrect")?.addEventListener("click", hostJudgeCorrect);
    byId("btnPBJudgeWrong")?.addEventListener("click", () => hostJudgeWrong(false));
    byId("btnPBSwapQ")?.addEventListener("click", hostSwapQuestion);
    byId("btnPBReplaceLetter")?.addEventListener("click", hostReplaceLetter);
    byId("btnPBCancelQ")?.addEventListener("click", hostCancelQuestion);
    byId("btnPBNextTurn")?.addEventListener("click", () => hostNextCellTurn());
    byId("btnPBToggleMidJoin")?.addEventListener("click", hostToggleMidGameJoin);
    byId("btnPBToggleFoul")?.addEventListener("click", hostToggleFoulPenalty);

    // Player buzzer (pointerdown zero-latency touch) & answer submission
    byId("playerBigBuzzerBtn")?.addEventListener("pointerdown", onPlayerBuzzerPointerDown, { passive: false });
    byId("btnPlayerSubmitAnswer")?.addEventListener("click", onPlayerSubmitAbsentAnswer);
    byId("playerAbsentAnswerInput")?.addEventListener("input", (e) => {
      if (pb.room && pb.room.buzzToken) {
        savePlayerAbsentDraft(pb.room.buzzToken, e.target.value);
      }
    });
    byId("playerAbsentAnswerInput")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); onPlayerSubmitAbsentAnswer(); }
    });
    byId("btnLeavePresenterPlayer")?.addEventListener("click", () => {
      leavePresenterRoomIfActive(false);
      if (typeof window.goToHome === "function") window.goToHome();
    });

    window.addEventListener("pagehide", () => {
      if (pb.active && !pb.isHost) {
        const b = bridge();
        if (b && typeof b.updatePresenterPresence === "function") {
          try { b.updatePresenterPresence(false, -1); } catch (_) {}
        }
      }
    });
  }

  window.onAndroidPresenterState = (payload) => applyRemotePresenterState(payload);
  window.onAndroidPresenterInvite = (raw) => {
    const c = extractPresenterCode(String(raw || ""));
    if (!c) return;
    savePendingPresenterInvite(c);
    const b = bridge();
    if (b && typeof b.consumePendingPresenterInvite === "function") {
      try { b.consumePendingPresenterInvite(); } catch (_) {}
    }
    openJoinScreen(c);
  };
  window.onAndroidPresenterBuzzResult = (res) => {
    pb.pendingBuzzClaim = false;
    if (res && !res.won && pb.room && pb.room.questionState === "answering" && pb.room.firstBuzzName) {
      if (typeof window.showToast === "function") window.showToast(`سبقك ${pb.room.firstBuzzName}!`);
    }
  };
  window.onAndroidPresenterSubmitResult = (res) => {
    pb.submittingAnswer = false;
    if (res && res.ok) {
      pb.submittedForToken = (pb.room && pb.room.buzzToken) || "submitted";
      clearPlayerAbsentDraft();
      if (typeof window.showToast === "function") window.showToast("تم إرسال إجابتك إلى المقدّم");
    } else if (res && res.error) {
      if (typeof window.showToast === "function") window.showToast(res.error);
    }
    renderPlayerScreenUI();
  };

  window.PresenterBuzzer = {
    isActive: () => Boolean(pb.active),
    isHost: () => Boolean(pb.active && pb.isHost),
    isSharedSetup,
    canEditSlot: canEditSlotInSharedSetup,
    canEditGlobal: () => (!isSharedSetup() || Boolean(pb.isHost)),
    isBuzzerSetup: () => Boolean(pb.inBuzzerSetup),
    clearBuzzerSetup: () => { pb.inBuzzerSetup = false; },
    onSetupSettingChanged: (slotOverride = "") => syncSetupSettingsFromUI(slotOverride),
    onSetupNameInput: (slot) => {
      if (!isSharedSetup() || pb.applyingRemoteSetup) return;
      if (!canEditSlotInSharedSetup(slot)) return;
      clearTimeout(pb.teamSyncTimerId);
      pb.teamSyncTimerId = setTimeout(() => syncSetupSettingsFromUI(slot), 320);
    },
    getSetupDraft: () => ({ ...pb.setupDraft }),
    restoreSetupDraft: (draft, inSetup) => {
      pb.inBuzzerSetup = Boolean(inSetup);
      if (draft && typeof draft === "object") {
        pb.setupDraft = {
          presenceMode: draft.presenceMode === "absent" ? "absent" : "present",
          foulPenaltyEnabled: draft.foulPenaltyEnabled !== false,
          autoOpenBuzzer: draft.autoOpenBuzzer !== false,
        };
      }
      renderSetupDraftUI();
    },
    markReconnecting: (asHost, targetScreen) => {
      pb.wasActiveHostOrPlayer = true;
      pb.isHost = Boolean(asHost);
      if (typeof window.hideAllScreens === "function") window.hideAllScreens();
      if (targetScreen === "presenter_player") {
        const scr = document.getElementById("presenterPlayerScreen");
        if (scr) scr.classList.remove("hidden");
        document.body.classList.add("in-game-screen");
        const buzzLabel = document.getElementById("playerBigBuzzerLabel");
        const buzzSub = document.getElementById("playerBigBuzzerSub");
        if (buzzLabel) buzzLabel.textContent = "جاري استعادة الاتصال...";
        if (buzzSub) buzzSub.textContent = "يرجى الانتظار لحظات";
        window.state.phase = "presenter_player";
      } else {
        const scr = document.getElementById("presenterBuzzerLobbyScreen");
        if (scr) scr.classList.remove("hidden");
        const shareWrap = document.getElementById("presenterLobbyShareCard");
        const playerWaitHint = document.getElementById("presenterLobbyPlayerWaitHint");
        const startBtn = document.getElementById("btnPresenterLobbyStart");
        if (shareWrap) shareWrap.classList.add("hidden");
        if (startBtn) startBtn.classList.add("hidden");
        if (playerWaitHint) {
          playerWaitHint.classList.remove("hidden");
          playerWaitHint.textContent = "جاري استعادة الاتصال بغرفة المقدّم...";
        }
        window.state.phase = "presenter_lobby";
      }
    },
    openChoiceModal,
    openJoinScreen,
    leaveIfActive: leavePresenterRoomIfActive,
    renderSetupDraftUI,
    renderHostBuzzerControls,
    onSetupStartClicked: () => {
      if (isSharedSetup()) return onSharedSetupActionClicked();
      if (!pb.inBuzzerSetup) return false;
      onSetupCreatePresenterRoom();
      return true;
    },
    onSetupCancelReady: () => {
      if (isSharedSetup()) return onSharedSetupCancelReady();
      return false;
    },
    onCellClicked: onHostCellClicked,
    onHostPauseChanged: (paused) => hostTogglePause(paused),
    onRestartMatch: () => {
      if (!pb.active || !pb.isHost) return false;
      startMatchFromLobby(false);
      return true;
    },
    onContinueSeries: (continueSeries, starterTurn) => {
      if (!pb.active || !pb.isHost) return false;
      startMatchFromLobby(Boolean(continueSeries), starterTurn || null);
      return true;
    },
    returnToLobby: () => {
      if (!pb.active || !pb.isHost) return false;
      clearHostAsyncTimers();
      if (typeof window.resetScreenOrientationToAuto === "function") window.resetScreenOrientationToAuto();
      window.state.paused = false;
      window.state.confettiActive = false;
      const confettiEl = document.getElementById("confettiCanvas");
      if (confettiEl) confettiEl.style.display = "none";
      document.getElementById("winModal")?.classList.add("hidden");
      document.getElementById("pauseModal")?.classList.add("hidden");
      pb.privateQuestion = null;
      const b = bridge();
      if (b && typeof b.resetPresenterPlayersReady === "function") {
        try { b.resetPresenterPlayersReady(); } catch (_) {}
      }
      syncHostPayload({
        status: "lobby",
        hostReady: false,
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
      });
      saveHostPrivate(null);
      openLobbyScreen();
      return true;
    },
    handleBack: () => {
      const choiceModal = document.getElementById("presenterChoiceModal");
      if (choiceModal && !choiceModal.classList.contains("hidden")) {
        choiceModal.classList.add("hidden");
        return "handled";
      }
      if (window.state.phase === "presenter_join" || window.state.phase === "presenter_lobby" || window.state.phase === "presenter_player") {
        leavePresenterRoomIfActive(false);
        if (typeof window.goToHome === "function") window.goToHome();
        return "handled";
      }
      return "";
    },
    initOnLoad: () => {
      bindPresenterEvents();
      const b = bridge();
      if (b && typeof b.getPresenterStateJson === "function") {
        try {
          const initial = JSON.parse(b.getPresenterStateJson());
          if (initial && initial.active) applyRemotePresenterState(initial);
        } catch (_) {}
      }
      const savedActiveP = readSavedActivePresenterRoom();
      const pInv =
        extractPresenterCode(window.location.search || "") ||
        extractPresenterCode(window.location.hash || "") ||
        loadPendingPresenterInvite() ||
        (b && typeof b.consumePendingPresenterInvite === "function" ? extractPresenterCode(b.consumePendingPresenterInvite()) : "");
      if (pInv && !pb.active && (!savedActiveP || pInv !== savedActiveP)) {
        window.onAndroidPresenterInvite(pInv);
        return true;
      }
      return false;
    },
  };
})();
