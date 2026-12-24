const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_123";
const BOB_UID = "bob_456";

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated user: cannot read or write /users profiles", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).get());
  await assertFails(unauthDb.collection("users").get());
  await assertFails(
    unauthDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Alice",
      matchesPlayed: 0,
      createdAt: new Date(Date.now() - 1000),
      updatedAt: new Date(Date.now() - 1000),
    })
  );
});

test("Authenticated owner: valid create, partial update, and delete succeed", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = new Date(Date.now() - 10000);

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "أحمد",
      email: "alice@example.com",
      matchesPlayed: 0,
      createdAt: created,
      updatedAt: created,
    })
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).get()
  );

  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).update({
      displayName: "أحمد المطيري",
      matchesPlayed: 1,
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Reject immutable createdAt mutation
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).update({
      createdAt: new Date(Date.now() - 500),
      updatedAt: new Date(Date.now() - 500),
    })
  );

  // Reject shadow/ghost field injection on fresh doc
  await assertFails(
    aliceDb.collection("users").doc("alice_shadow").set({
      userId: "alice_shadow",
      displayName: "Alice",
      isAdmin: true,
      createdAt: created,
      updatedAt: created,
    })
  );

  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).delete());
});

test("Authenticated user: cannot read, list, or modify another user's profile", async () => {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await context.firestore().collection("users").doc(BOB_UID).set({
      userId: BOB_UID,
      displayName: "Bob",
      matchesPlayed: 3,
      createdAt: new Date(Date.now() - 10000),
      updatedAt: new Date(Date.now() - 10000),
    });
  });

  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  await assertFails(aliceDb.collection("users").doc(BOB_UID).get());
  await assertFails(aliceDb.collection("users").get());
  await assertFails(
    aliceDb.collection("users").doc(BOB_UID).update({
      displayName: "Hijacked",
      updatedAt: new Date(Date.now() - 1000),
    })
  );
});

test("Validation bounds: rejects mismatched userId, oversized displayName, and future timestamps", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const nowPast = new Date(Date.now() - 1000);

  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: BOB_UID,
      displayName: "Alice",
      createdAt: nowPast,
      updatedAt: nowPast,
    })
  );

  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "A".repeat(100),
      createdAt: nowPast,
      updatedAt: nowPast,
    })
  );

  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      displayName: "Alice",
      createdAt: new Date(Date.now() + 60000),
      updatedAt: nowPast,
    })
  );
});

test("Match history (/users/{uid}/matches): owner create/list/delete succeed, update & unauth/cross-user fail", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const nowPast = new Date(Date.now() - 2000);

  const validMatch = {
    userId: ALICE_UID,
    winnerTeam: "red",
    winnerName: "الفريق الأحمر",
    redName: "الفريق الأحمر",
    blueName: "الفريق الأزرق",
    boardSize: 5,
    durationSeconds: 135,
    redCorrect: 6,
    blueCorrect: 3,
    createdAt: nowPast,
  };

  // Unauthenticated cannot read or write match history
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).collection("matches").get());
  await assertFails(unauthDb.collection("users").doc(ALICE_UID).collection("matches").doc("m1").set(validMatch));

  // Owner can create, list, get, and delete match record
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).collection("matches").doc("m1").set(validMatch));
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).collection("matches").orderBy("createdAt", "desc").limit(50).get());
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).collection("matches").doc("m1").get());

  // Match records are immutable (update rejected)
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).collection("matches").doc("m1").update({
      durationSeconds: 10,
    })
  );

  // Another user (Bob) cannot read, list, create, or delete Alice's match records
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("matches").get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("matches").doc("m1").get());
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("matches").doc("m2").set(validMatch));
  await assertFails(bobDb.collection("users").doc(ALICE_UID).collection("matches").doc("m1").delete());

  // Owner can delete own match record
  await assertSucceeds(aliceDb.collection("users").doc(ALICE_UID).collection("matches").doc("m1").delete());
});

test("Match history validation bounds: rejects invalid winnerTeam, boardSize, durationSeconds, and extra fields", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const nowPast = new Date(Date.now() - 2000);
  const base = {
    userId: ALICE_UID,
    winnerTeam: "blue",
    winnerName: "الفريق الأزرق",
    redName: "الفريق الأحمر",
    blueName: "الفريق الأزرق",
    boardSize: 5,
    durationSeconds: 90,
    redCorrect: 2,
    blueCorrect: 5,
    createdAt: nowPast,
  };

  await assertFails(aliceDb.collection("users").doc(ALICE_UID).collection("matches").doc("bad_team").set({
    ...base,
    winnerTeam: "green",
  }));

  await assertFails(aliceDb.collection("users").doc(ALICE_UID).collection("matches").doc("bad_size").set({
    ...base,
    boardSize: 2,
  }));

  await assertFails(aliceDb.collection("users").doc(ALICE_UID).collection("matches").doc("bad_dur").set({
    ...base,
    durationSeconds: -5,
  }));

  await assertFails(aliceDb.collection("users").doc(ALICE_UID).collection("matches").doc("extra").set({
    ...base,
    injected: true,
  }));
});

test("Online rooms (/rooms/{roomCode}): host creates, guest joins, both edit settings, outsiders blocked, finished locked", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const charlieDb = testEnv.authenticatedContext("charlie_789").firestore();
  const nowPast = new Date(Date.now() - 2000);
  const roomRefAlice = aliceDb.collection("rooms").doc("H7K2M9");
  const roomRefBob = bobDb.collection("rooms").doc("H7K2M9");
  const roomRefCharlie = charlieDb.collection("rooms").doc("H7K2M9");

  const validRoom = {
    roomCode: "H7K2M9",
    hostUid: ALICE_UID,
    hostName: "أحمد",
    memberUids: [ALICE_UID],
    status: "waiting",
    redName: "أحمد",
    blueName: "الفريق الأزرق",
    redColor: "red",
    blueColor: "blue",
    redTone: "classic_low",
    blueTone: "crystal_bell",
    boardSize: 5,
    difficultyMode: "progressive",
    totalRounds: 1,
    currentRound: 1,
    redRoundWins: 0,
    blueRoundWins: 0,
    hostReady: false,
    guestReady: false,
    gamePhase: "pick_cell",
    turn: "red",
    boardLetters: ["أ", "ب", "ت"],
    boardOwners: ["", "", ""],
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
    createdAt: nowPast,
    updatedAt: nowPast,
  };

  // Unauthenticated cannot read or create rooms
  await assertFails(unauthDb.collection("rooms").doc("H7K2M9").get());
  await assertFails(unauthDb.collection("rooms").doc("H7K2M9").set(validRoom));

  // Host creates waiting room
  await assertSucceeds(roomRefAlice.set(validRoom));

  // Guest can inspect waiting room by exact code, then join
  await assertSucceeds(roomRefBob.get());
  await assertSucceeds(
    roomRefBob.update({
      guestUid: BOB_UID,
      guestName: "سارة",
      memberUids: [ALICE_UID, BOB_UID],
      status: "ready",
      blueName: "سارة",
      updatedAt: new Date(Date.now() - 1000),
    })
  );

  // Outsider (Charlie) cannot read active/ready room, list rooms, or update room
  await assertFails(roomRefCharlie.get());
  await assertFails(charlieDb.collection("rooms").get());
  await assertFails(roomRefCharlie.update({ boardSize: 7, updatedAt: new Date(Date.now() - 500) }));

  // Scoped list query for member succeeds
  await assertSucceeds(bobDb.collection("rooms").where("memberUids", "array-contains", BOB_UID).get());

  // Guest can edit own team (blueName, blueColor, blueTone), but cannot edit Host settings (boardSize, totalRounds, redName/redColor/redTone)
  await assertSucceeds(
    roomRefBob.update({
      blueName: "سارة الذكية",
      blueColor: "teal",
      blueTone: "arcade_sharp",
      updatedAt: new Date(Date.now() - 500),
    })
  );
  await assertFails(
    roomRefBob.update({
      boardSize: 7,
      updatedAt: new Date(Date.now() - 480),
    })
  );
  await assertFails(
    roomRefBob.update({
      difficultyMode: "3",
      updatedAt: new Date(Date.now() - 475),
    })
  );
  await assertFails(
    roomRefBob.update({
      redColor: "green",
      updatedAt: new Date(Date.now() - 470),
    })
  );

  // Host can edit host settings (boardSize, difficultyMode, totalRounds, redName/redColor/redTone), but cannot edit Guest team settings
  await assertSucceeds(
    roomRefAlice.update({
      boardSize: 7,
      difficultyMode: "2",
      totalRounds: 3,
      redColor: "purple",
      updatedAt: new Date(Date.now() - 460),
    })
  );
  await assertFails(
    roomRefAlice.update({
      difficultyMode: "extreme",
      updatedAt: new Date(Date.now() - 458),
    })
  );
  await assertFails(
    roomRefAlice.update({
      blueColor: "pink",
      updatedAt: new Date(Date.now() - 455),
    })
  );
  await assertFails(
    roomRefAlice.update({
      totalRounds: 6,
      updatedAt: new Date(Date.now() - 450),
    })
  );

  // Neither player can start playing directly before the other player becomes ready
  await assertFails(
    roomRefAlice.update({
      status: "playing",
      updatedAt: new Date(Date.now() - 440),
    })
  );
  await assertFails(
    roomRefBob.update({
      status: "playing",
      updatedAt: new Date(Date.now() - 438),
    })
  );

  const sampleLetters25 = Array.from({ length: 25 }, (_, i) => String.fromCharCode(0x0623 + (i % 20)));
  const sampleOwners25 = Array.from({ length: 25 }, () => "");
  const fullStartPayload = {
    status: "playing",
    hostReady: false,
    guestReady: false,
    currentRound: 2,
    redRoundWins: 1,
    blueRoundWins: 0,
    gamePhase: "pick_cell",
    turn: "red",
    boardLetters: sampleLetters25,
    boardOwners: sampleOwners25,
    selectedR: -1,
    selectedC: -1,
    questionId: "",
    questionLetter: "",
    questionType: "",
    questionText: "",
    questionAnswer: "",
    submittedAnswer: "",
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
    matchStartedAtMs: Date.now() - 500,
    questionStartedAtMs: 0,
    skipRequestStatus: "",
    skipRequestBy: "",
  };

  // Guest clicks Ready, cancels Ready, then marks Ready and Host starts with full startNewMatch payload
  await assertSucceeds(
    roomRefBob.update({
      guestReady: true,
      updatedAt: new Date(Date.now() - 430),
    })
  );
  await assertSucceeds(
    roomRefBob.update({
      guestReady: false,
      updatedAt: new Date(Date.now() - 425),
    })
  );
  await assertSucceeds(
    roomRefBob.update({
      guestReady: true,
      updatedAt: new Date(Date.now() - 420),
    })
  );
  await assertSucceeds(
    roomRefAlice.update({
      ...fullStartPayload,
      updatedAt: new Date(Date.now() - 410),
    })
  );

  // Return to lobby/ready, Host marks Ready, cancels, marks Ready again, and Guest starts with full startNewMatch payload
  await assertSucceeds(
    roomRefAlice.update({
      status: "ready",
      hostReady: false,
      guestReady: false,
      updatedAt: new Date(Date.now() - 405),
    })
  );
  await assertSucceeds(
    roomRefAlice.update({
      hostReady: true,
      updatedAt: new Date(Date.now() - 403),
    })
  );
  await assertSucceeds(
    roomRefAlice.update({
      hostReady: false,
      updatedAt: new Date(Date.now() - 402),
    })
  );
  await assertSucceeds(
    roomRefAlice.update({
      hostReady: true,
      updatedAt: new Date(Date.now() - 401),
    })
  );
  await assertSucceeds(
    roomRefBob.update({
      ...fullStartPayload,
      turn: "blue",
      updatedAt: new Date(Date.now() - 400),
    })
  );

  // Members can send valid quick messages, invalid quickMsgKey is rejected
  await assertSucceeds(
    roomRefBob.update({
      quickMsgId: "qm_1",
      quickMsgKey: "nice",
      quickMsgSender: "blue",
      quickMsgText: "👏 أحسنت!",
      updatedAt: new Date(Date.now() - 350),
    })
  );
  await assertFails(
    roomRefBob.update({
      quickMsgId: "qm_bad",
      quickMsgKey: "invalid_key",
      quickMsgSender: "blue",
      quickMsgText: "bad",
      updatedAt: new Date(Date.now() - 340),
    })
  );

  // Members can submit typed answer during online gameplay, oversized answer is rejected
  await assertSucceeds(
    roomRefBob.update({
      submittedAnswer: "القاهرة",
      answerRevealed: true,
      updatedAt: new Date(Date.now() - 320),
    })
  );
  await assertFails(
    roomRefBob.update({
      submittedAnswer: "أ".repeat(161),
      updatedAt: new Date(Date.now() - 310),
    })
  );

  // Reject pre-filled guestUid on room creation
  await assertFails(
    aliceDb.collection("rooms").doc("H7K2MA").set({
      ...validRoom,
      roomCode: "H7K2MA",
      guestUid: BOB_UID,
    })
  );

  // Reject spoofed quickMsgSender (guest pretending to send as red)
  await assertFails(
    roomRefBob.update({
      quickMsgId: "qm_spoof",
      quickMsgKey: "nice",
      quickMsgSender: "red",
      quickMsgText: "👏 أحسنت!",
      updatedAt: new Date(Date.now() - 335),
    })
  );

  // Reject out-of-range skips, out-of-range selectedR, and oversized questionId
  await assertFails(
    roomRefBob.update({
      redSkips: 5,
      updatedAt: new Date(Date.now() - 332),
    })
  );
  await assertFails(
    roomRefBob.update({
      selectedR: 99,
      updatedAt: new Date(Date.now() - 331),
    })
  );
  await assertFails(
    roomRefBob.update({
      questionId: "q".repeat(81),
      updatedAt: new Date(Date.now() - 330),
    })
  );

  // Reject membership hijacking or extra shadow fields
  await assertFails(
    roomRefBob.update({
      memberUids: [BOB_UID],
      updatedAt: new Date(Date.now() - 300),
    })
  );

  // Members can request, reject, and accept online revenge round while keeping valid schema
  await assertSucceeds(
    roomRefBob.update({
      revengeRequestStatus: "pending",
      revengeRequestBy: "blue",
      revengeRequestFromName: "سارة الذكية",
      revengeStarterTurn: "blue",
      updatedAt: new Date(Date.now() - 250),
    })
  );
  await assertFails(
    roomRefBob.update({
      revengeRequestStatus: "invalid_status",
      updatedAt: new Date(Date.now() - 245),
    })
  );
  await assertSucceeds(
    roomRefAlice.update({
      revengeRequestStatus: "",
      revengeRequestBy: "",
      revengeRequestFromName: "",
      revengeStarterTurn: "",
      turn: "blue",
      updatedAt: new Date(Date.now() - 240),
    })
  );

  // Terminal state lock: once status reaches 'finished', no further updates allowed
  await assertSucceeds(
    roomRefAlice.update({
      status: "finished",
      winnerTeam: "red",
      updatedAt: new Date(Date.now() - 200),
    })
  );
  await assertFails(
    roomRefBob.update({
      boardSize: 3,
      updatedAt: new Date(Date.now() - 100),
    })
  );

  // Only host can delete room
  await assertFails(roomRefBob.delete());
  await assertSucceeds(roomRefAlice.delete());
});

test("Question reports (/question_reports/{reportId}): guests can create, only verified admin email can read/update/delete", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const aliceDb = testEnv.authenticatedContext(ALICE_UID, {
    email: "alice@example.com",
    email_verified: true,
  }).firestore();
  const previousAdminDb = testEnv.authenticatedContext("prev_admin_uid", {
    email: "lapbshaery10@gmail.com",
    email_verified: true,
  }).firestore();
  const spoofedAdminDb = testEnv.authenticatedContext("spoof_uid", {
    email: "lwyrayd77@gmail.com",
    email_verified: false,
  }).firestore();
  const adminDb = testEnv.authenticatedContext("admin_uid", {
    email: "lwyrayd77@gmail.com",
    email_verified: true,
  }).firestore();

  const validReport = {
    questionId: "q_baa_12",
    questionLetter: "ب",
    questionText: "ما اسم الدولة التي عاصمتها بيروت؟",
    reason: "wrong_answer",
    reasonLabel: "الإجابة خاطئة",
    note: "يرجى مراجعة الإجابة",
    deviceId: "dev_1234567890",
    reporterUid: "",
    reviewed: false,
    createdAt: new Date(Date.now() - 1500),
  };

  // Guest can create valid report without sign-in
  await assertSucceeds(unauthDb.collection("question_reports").doc("rep_guest_1").set(validReport));

  // Signed-in user can create with matching reporterUid, cannot spoof another UID or pre-mark reviewed
  await assertSucceeds(
    aliceDb.collection("question_reports").doc("rep_alice_1").set({
      ...validReport,
      reporterUid: ALICE_UID,
    })
  );
  await assertFails(
    aliceDb.collection("question_reports").doc("rep_spoof_uid").set({
      ...validReport,
      reporterUid: BOB_UID,
    })
  );
  await assertFails(
    unauthDb.collection("question_reports").doc("rep_reviewed_true").set({
      ...validReport,
      reviewed: true,
    })
  );
  await assertFails(
    unauthDb.collection("question_reports").doc("rep_bad_reason").set({
      ...validReport,
      reason: "random_reason",
    })
  );

  // Neither guest, ordinary user, previous admin email, nor unverified-email spoof can read/list/update/delete reports
  await assertFails(unauthDb.collection("question_reports").doc("rep_guest_1").get());
  await assertFails(unauthDb.collection("question_reports").get());
  await assertFails(aliceDb.collection("question_reports").doc("rep_guest_1").get());
  await assertFails(aliceDb.collection("question_reports").get());
  await assertFails(aliceDb.collection("question_reports").doc("rep_alice_1").delete());
  await assertFails(previousAdminDb.collection("question_reports").doc("rep_guest_1").get());
  await assertFails(previousAdminDb.collection("question_reports").get());
  await assertFails(spoofedAdminDb.collection("question_reports").get());

  // Verified admin email can read, list, mark reviewed, and delete reports
  await assertSucceeds(adminDb.collection("question_reports").doc("rep_guest_1").get());
  await assertSucceeds(adminDb.collection("question_reports").get());
  await assertSucceeds(
    adminDb.collection("question_reports").doc("rep_guest_1").update({ reviewed: true })
  );
  await assertFails(
    adminDb.collection("question_reports").doc("rep_guest_1").update({ reason: "ambiguous" })
  );
  await assertSucceeds(adminDb.collection("question_reports").doc("rep_alice_1").delete());
});

test("Presenter rooms (/presenter_rooms/{roomCode}): host-only create, atomic join/buzz, private Q&A, absent submission", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const anonDb = testEnv.authenticatedContext("anon_p1", {
    firebase: { sign_in_provider: "anonymous" },
  }).firestore();
  const anonP2Db = testEnv.authenticatedContext("anon_p2", {
    firebase: { sign_in_provider: "anonymous" },
  }).firestore();
  const hostDb = testEnv.authenticatedContext(ALICE_UID, {
    firebase: { sign_in_provider: "google.com" },
  }).firestore();
  const outsiderDb = testEnv.authenticatedContext("outsider_999", {
    firebase: { sign_in_provider: "google.com" },
  }).firestore();

  const CODE = "K7M2P9";
  const nowPast = new Date(Date.now() - 2000);
  const hostRoomRef = hostDb.collection("presenter_rooms").doc(CODE);
  const p1RoomRef = anonDb.collection("presenter_rooms").doc(CODE);
  const p2RoomRef = anonP2Db.collection("presenter_rooms").doc(CODE);
  const outsiderRoomRef = outsiderDb.collection("presenter_rooms").doc(CODE);

  const baseRoom = {
    roomCode: CODE,
    hostUid: ALICE_UID,
    hostName: "المقدم",
    status: "lobby",
    presenceMode: "absent",
    foulPenaltyEnabled: true,
    autoOpenBuzzer: true,
    allowMidGameJoin: false,
    memberUids: [ALICE_UID],
    redPlayerUids: [],
    bluePlayerUids: [],
    playerNames: [],
    kickedUids: [],
    redName: "الفريق الأول",
    blueName: "الفريق الثاني",
    redColor: "red",
    blueColor: "blue",
    redTone: "classic_low",
    blueTone: "crystal_bell",
    boardSize: 5,
    difficultyMode: "progressive",
    totalRounds: 1,
    currentRound: 1,
    redRoundWins: 0,
    blueRoundWins: 0,
    turn: "red",
    boardLetters: ["أ", "ب", "ت"],
    boardOwners: ["", "", ""],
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
    createdAt: nowPast,
    updatedAt: nowPast,
    expireAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  };

  // Unauthenticated and anonymous users cannot create rooms or list globally
  await assertFails(unauthDb.collection("presenter_rooms").doc(CODE).get());
  await assertFails(anonDb.collection("presenter_rooms").doc(CODE).set(baseRoom));
  await assertFails(outsiderDb.collection("presenter_rooms").get());

  // Google host creates room; invalid ambiguous code or past/missing expireAt rejected
  await assertFails(
    hostDb.collection("presenter_rooms").doc("K7O2P0").set({
      ...baseRoom,
      roomCode: "K7O2P0",
    })
  );
  await assertFails(
    hostDb.collection("presenter_rooms").doc("K7M2PA").set({
      ...baseRoom,
      roomCode: "K7M2PA",
      expireAt: nowPast,
    })
  );
  await assertSucceeds(hostRoomRef.set(baseRoom));

  // Host saves private question/answer in /private/host_state; players cannot read/write it
  const hostStateRef = hostRoomRef.collection("private").doc("host_state");
  await assertSucceeds(
    hostStateRef.set({
      hostUid: ALICE_UID,
      questionId: "q1",
      questionLetter: "أ",
      questionType: "ثقافة",
      questionText: "ما هي عاصمة الأردن؟",
      questionAnswer: "عمّان",
      questionAlts: ["عمان"],
      updatedAt: nowPast,
    })
  );
  await assertFails(p1RoomRef.collection("private").doc("host_state").get());
  await assertFails(p1RoomRef.collection("private").get());

  // Mismatched /players/{uid} name or team against room doc after batch is rejected
  const badTeamBatchP1 = anonDb.batch();
  badTeamBatchP1.update(p1RoomRef, {
    memberUids: [ALICE_UID, "anon_p1"],
    redPlayerUids: ["anon_p1"],
    bluePlayerUids: [],
    playerNames: ["سعود"],
    updatedAt: new Date(Date.now() - 1000),
  });
  badTeamBatchP1.set(p1RoomRef.collection("players").doc("anon_p1"), {
    uid: "anon_p1",
    name: "سعود",
    team: "blue",
    connected: true,
    foulUntilMs: 0,
    kicked: false,
    joinedAt: nowPast,
    lastSeenAt: nowPast,
  });
  await assertFails(badTeamBatchP1.commit());

  const badNameBatchP1 = anonDb.batch();
  badNameBatchP1.update(p1RoomRef, {
    memberUids: [ALICE_UID, "anon_p1"],
    redPlayerUids: ["anon_p1"],
    bluePlayerUids: [],
    playerNames: ["سعود"],
    updatedAt: new Date(Date.now() - 1000),
  });
  badNameBatchP1.set(p1RoomRef.collection("players").doc("anon_p1"), {
    uid: "anon_p1",
    name: "اسم_مختلف",
    team: "red",
    connected: true,
    foulUntilMs: 0,
    kicked: false,
    joinedAt: nowPast,
    lastSeenAt: nowPast,
  });
  await assertFails(badNameBatchP1.commit());

  // Player 1 joins Team Red via WriteBatch (room update + /players/{uid} create)
  const batchP1 = anonDb.batch();
  batchP1.update(p1RoomRef, {
    memberUids: [ALICE_UID, "anon_p1"],
    redPlayerUids: ["anon_p1"],
    bluePlayerUids: [],
    playerNames: ["سعود"],
    updatedAt: new Date(Date.now() - 1000),
  });
  batchP1.set(p1RoomRef.collection("players").doc("anon_p1"), {
    uid: "anon_p1",
    name: "سعود",
    team: "red",
    connected: true,
    foulUntilMs: 0,
    kicked: false,
    joinedAt: nowPast,
    lastSeenAt: nowPast,
  });
  await assertSucceeds(batchP1.commit());

  // Duplicate name ("سعود") rejected for Player 2
  const dupBatchP2 = anonP2Db.batch();
  dupBatchP2.update(p2RoomRef, {
    memberUids: [ALICE_UID, "anon_p1", "anon_p2"],
    redPlayerUids: ["anon_p1"],
    bluePlayerUids: ["anon_p2"],
    playerNames: ["سعود", "سعود"],
    updatedAt: new Date(Date.now() - 900),
  });
  dupBatchP2.set(p2RoomRef.collection("players").doc("anon_p2"), {
    uid: "anon_p2",
    name: "سعود",
    team: "blue",
    connected: true,
    foulUntilMs: 0,
    kicked: false,
    joinedAt: nowPast,
    lastSeenAt: nowPast,
  });
  await assertFails(dupBatchP2.commit());

  // Player 2 joins Team Blue with valid unique Arabic name containing space & digit
  const batchP2 = anonP2Db.batch();
  batchP2.update(p2RoomRef, {
    memberUids: [ALICE_UID, "anon_p1", "anon_p2"],
    redPlayerUids: ["anon_p1"],
    bluePlayerUids: ["anon_p2"],
    playerNames: ["سعود", "نورة 2"],
    updatedAt: new Date(Date.now() - 800),
  });
  batchP2.set(p2RoomRef.collection("players").doc("anon_p2"), {
    uid: "anon_p2",
    name: "نورة 2",
    team: "blue",
    connected: true,
    foulUntilMs: 0,
    kicked: false,
    joinedAt: nowPast,
    lastSeenAt: nowPast,
  });
  await assertSucceeds(batchP2.commit());

  // Host and joined players can list /players collection; outsider cannot
  const hostPlayersSnap = await assertSucceeds(hostRoomRef.collection("players").get());
  assert.equal(hostPlayersSnap.size, 2);
  const p1PlayersSnap = await assertSucceeds(p1RoomRef.collection("players").get());
  assert.equal(p1PlayersSnap.size, 2);
  await assertSucceeds(p2RoomRef.collection("players").get());
  await assertFails(outsiderRoomRef.collection("players").get());

  // Host starts playing and opens buzzer; outsider cannot read non-lobby room when allowMidGameJoin=false
  await assertSucceeds(
    hostRoomRef.update({
      status: "playing",
      questionState: "buzz_open",
      buzzToken: "btok_1",
      questionLetter: "أ",
      questionType: "ثقافة",
      publicQuestionText: "ما هي عاصمة الأردن؟",
      buzzOpenedAtMs: Date.now() - 500,
      matchStartedAtMs: Date.now() - 500,
      updatedAt: new Date(Date.now() - 500),
    })
  );
  await assertFails(outsiderRoomRef.get());

  // Host cannot publish revealedAnswer while questionState is still buzz_open
  await assertFails(
    hostRoomRef.update({
      revealedAnswer: "عمّان",
      updatedAt: new Date(Date.now() - 480),
    })
  );

  // Player cannot spoof team, name, or future firstBuzzAtMs (> +5000ms), or buzz while fouled
  await assertFails(
    p1RoomRef.update({
      firstBuzzUid: "anon_p1",
      firstBuzzName: "سعود",
      firstBuzzTeam: "blue",
      firstBuzzAtMs: Date.now() - 450,
      questionState: "answering",
      updatedAt: new Date(Date.now() - 450),
    })
  );
  await assertFails(
    p1RoomRef.update({
      firstBuzzUid: "anon_p1",
      firstBuzzName: "سعود",
      firstBuzzTeam: "red",
      firstBuzzAtMs: Date.now() + 20000,
      questionState: "answering",
      updatedAt: new Date(Date.now() - 450),
    })
  );
  // Set foulUntilMs on Player 2 in future and verify P2 cannot claim buzz while fouled
  await assertSucceeds(
    p2RoomRef.collection("players").doc("anon_p2").update({
      foulUntilMs: Date.now() + 3000,
      lastSeenAt: new Date(Date.now() - 420),
    })
  );
  await assertFails(
    p2RoomRef.update({
      firstBuzzUid: "anon_p2",
      firstBuzzName: "نورة 2",
      firstBuzzTeam: "blue",
      firstBuzzAtMs: Date.now() - 410,
      questionState: "answering",
      updatedAt: new Date(Date.now() - 410),
    })
  );
  await assertSucceeds(
    p1RoomRef.update({
      firstBuzzUid: "anon_p1",
      firstBuzzName: "سعود",
      firstBuzzTeam: "red",
      firstBuzzAtMs: Date.now() - 400,
      questionState: "answering",
      updatedAt: new Date(Date.now() - 400),
    })
  );

  // Second player concurrent buzz fails because firstBuzzUid != ''
  await assertFails(
    p2RoomRef.update({
      firstBuzzUid: "anon_p2",
      firstBuzzName: "نورة 2",
      firstBuzzTeam: "blue",
      firstBuzzAtMs: Date.now() - 390,
      questionState: "answering",
      updatedAt: new Date(Date.now() - 390),
    })
  );

  // Absent mode submission: only firstBuzzUid ("anon_p1") can submit once (<=60 chars), only host can read/list
  const subRefP1 = p1RoomRef.collection("submissions").doc("btok_1");
  const subRefP2 = p2RoomRef.collection("submissions").doc("btok_1");
  const subRefHost = hostRoomRef.collection("submissions").doc("btok_1");
  await assertFails(
    subRefP2.set({
      uid: "anon_p2",
      playerName: "نورة 2",
      team: "blue",
      buzzToken: "btok_1",
      answerText: "عمان",
      submittedAt: nowPast,
    })
  );
  // Spoofed playerName in submissions must be rejected even for firstBuzzUid
  await assertFails(
    subRefP1.set({
      uid: "anon_p1",
      playerName: "اسم_مزور",
      team: "red",
      buzzToken: "btok_1",
      answerText: "عمان",
      submittedAt: nowPast,
    })
  );
  await assertSucceeds(
    subRefP1.set({
      uid: "anon_p1",
      playerName: "سعود",
      team: "red",
      buzzToken: "btok_1",
      answerText: "عمان",
      submittedAt: nowPast,
    })
  );
  // Cannot overwrite/edit single submission
  await assertFails(subRefP1.update({ answerText: "تعديل" }));
  // Players cannot get or list submissions; host can get and list
  await assertFails(subRefP1.get());
  await assertFails(subRefP2.get());
  await assertFails(p1RoomRef.collection("submissions").get());
  await assertSucceeds(subRefHost.get());
  const hostSubsSnap = await assertSucceeds(hostRoomRef.collection("submissions").get());
  assert.equal(hostSubsSnap.size, 1);

  // Player can update own heartbeat/foulUntilMs within [existing, now + 5000ms], cannot decrease or exceed +5000ms or mutate team
  const validFoul = Date.now() + 2000;
  await assertSucceeds(
    p1RoomRef.collection("players").doc("anon_p1").update({
      connected: false,
      foulUntilMs: validFoul,
      lastSeenAt: new Date(Date.now() - 100),
    })
  );
  await assertFails(
    p1RoomRef.collection("players").doc("anon_p1").update({
      foulUntilMs: validFoul - 500,
      lastSeenAt: new Date(Date.now() - 95),
    })
  );
  await assertFails(
    p1RoomRef.collection("players").doc("anon_p1").update({
      foulUntilMs: Date.now() + 20000,
      lastSeenAt: new Date(Date.now() - 92),
    })
  );
  await assertFails(
    p1RoomRef.collection("players").doc("anon_p1").update({
      team: "blue",
      lastSeenAt: new Date(Date.now() - 90),
    })
  );

  // Host cannot flip presenceMode after lobby
  await assertFails(
    hostRoomRef.update({
      presenceMode: "present",
      updatedAt: new Date(Date.now() - 50),
    })
  );

  // Host can resolve question and reveal answer + submitted answer to players
  await assertSucceeds(
    hostRoomRef.update({
      questionState: "resolved",
      revealedAnswer: "عمّان",
      revealedSubmittedAnswer: "عمان",
      revealedSubmittedName: "سعود",
      lockedRed: false,
      lockedBlue: false,
      firstBuzzUid: "",
      firstBuzzName: "",
      firstBuzzTeam: "",
      firstBuzzAtMs: 0,
      redCorrect: 1,
      updatedAt: new Date(Date.now() - 40),
    })
  );

  // Host can kick a player (remove from memberUids/redPlayerUids and add to kickedUids) and update /players doc
  await assertSucceeds(
    hostRoomRef.update({
      memberUids: [ALICE_UID, "anon_p2"],
      redPlayerUids: [],
      playerNames: ["نورة"],
      kickedUids: ["anon_p1"],
      updatedAt: new Date(Date.now() - 30),
    })
  );
  await assertSucceeds(
    hostRoomRef.collection("players").doc("anon_p1").update({
      kicked: true,
      lastSeenAt: new Date(Date.now() - 25),
    })
  );
  // Kicked player can no longer read room or buzz
  await assertFails(p1RoomRef.get());

  // Host deletes subcollections (private, submissions, players) BEFORE deleting room
  await assertSucceeds(hostStateRef.delete());
  await assertSucceeds(subRefHost.delete());
  await assertSucceeds(hostRoomRef.collection("players").doc("anon_p1").delete());
  await assertSucceeds(hostRoomRef.collection("players").doc("anon_p2").delete());
  await assertFails(p2RoomRef.delete());
  await assertSucceeds(hostRoomRef.delete());

  // Present mode ("حاضر"): public room doc must NEVER contain question text OR revealed answer
  const presentCode = "P4N8R3";
  const presentRef = hostDb.collection("presenter_rooms").doc(presentCode);
  await assertSucceeds(
    presentRef.set({
      ...baseRoom,
      roomCode: presentCode,
      presenceMode: "present",
    })
  );
  await assertFails(
    presentRef.update({
      status: "playing",
      questionState: "reading",
      publicQuestionText: "سؤال سري",
      updatedAt: new Date(Date.now() - 20),
    })
  );
  await assertFails(
    presentRef.update({
      status: "playing",
      questionState: "resolved",
      revealedAnswer: "إجابة سرية",
      updatedAt: new Date(Date.now() - 15),
    })
  );
  await assertSucceeds(
    presentRef.update({
      status: "playing",
      questionState: "resolved",
      publicQuestionText: "",
      revealedAnswer: "",
      revealedSubmittedAnswer: "",
      revealedSubmittedName: "",
      updatedAt: new Date(Date.now() - 10),
    })
  );
  await assertSucceeds(presentRef.delete());
});

test("Admin list access: verified lwyrayd77@gmail.com can list users, rooms, and presenter_rooms; non-admins/unverified fail", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const aliceDb = testEnv.authenticatedContext(ALICE_UID, {
    email: "alice@example.com",
    email_verified: true,
  }).firestore();
  const unverifiedAdminDb = testEnv.authenticatedContext("admin_unverified", {
    email: "lwyrayd77@gmail.com",
    email_verified: false,
  }).firestore();
  const adminDb = testEnv.authenticatedContext("admin_uid", {
    email: "lwyrayd77@gmail.com",
    email_verified: true,
  }).firestore();

  await assertSucceeds(adminDb.collection("users").get());
  await assertSucceeds(adminDb.collection("rooms").where("status", "in", ["waiting", "ready", "playing"]).get());
  await assertSucceeds(adminDb.collection("presenter_rooms").where("status", "in", ["lobby", "playing", "paused"]).get());

  await assertFails(unverifiedAdminDb.collection("users").get());
  await assertFails(unverifiedAdminDb.collection("rooms").where("status", "in", ["waiting", "ready", "playing"]).get());
  await assertFails(unverifiedAdminDb.collection("presenter_rooms").where("status", "in", ["lobby", "playing", "paused"]).get());

  await assertFails(aliceDb.collection("users").get());
  await assertFails(aliceDb.collection("rooms").where("status", "in", ["waiting", "ready", "playing"]).get());
  await assertFails(aliceDb.collection("presenter_rooms").where("status", "in", ["lobby", "playing", "paused"]).get());

  await assertFails(unauthDb.collection("users").get());
  await assertFails(unauthDb.collection("rooms").get());
  await assertFails(unauthDb.collection("presenter_rooms").get());
});

test("Feedback (/feedback): players can create valid entries; only verified admin can read/update/delete", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const aliceDb = testEnv.authenticatedContext(ALICE_UID, {
    email: "alice@example.com",
    email_verified: true,
  }).firestore();
  const unverifiedAdminDb = testEnv.authenticatedContext("admin_unverified", {
    email: "lwyrayd77@gmail.com",
    email_verified: false,
  }).firestore();
  const adminDb = testEnv.authenticatedContext("admin_uid", {
    email: "lwyrayd77@gmail.com",
    email_verified: true,
  }).firestore();
  const nowPast = new Date(Date.now() - 1000);

  const validFeedback = {
    type: "suggestion",
    text: "اقترح إضافة تصنيف أسئلة جديدة في التاريخ",
    contact: "player@example.com",
    deviceId: "dev_abc12345",
    status: "new",
    createdAt: nowPast,
  };

  // Valid create without optional contact & with contact
  await assertSucceeds(
    unauthDb.collection("feedback").doc("fb_valid_1").set({
      type: "bug",
      text: "يوجد بطء بسيط عند فتح الشاشة",
      deviceId: "web_12345678",
      status: "new",
      createdAt: nowPast,
    })
  );
  await assertSucceeds(aliceDb.collection("feedback").doc("fb_valid_2").set(validFeedback));

  // Invalid creates rejected
  await assertFails(
    unauthDb.collection("feedback").doc("fb_short").set({
      ...validFeedback,
      text: "ab",
    })
  );
  await assertFails(
    unauthDb.collection("feedback").doc("fb_long").set({
      ...validFeedback,
      text: "ح".repeat(501),
    })
  );
  await assertFails(
    unauthDb.collection("feedback").doc("fb_bad_type").set({
      ...validFeedback,
      type: "other",
    })
  );
  await assertFails(
    unauthDb.collection("feedback").doc("fb_bad_status").set({
      ...validFeedback,
      status: "done",
    })
  );
  await assertFails(
    unauthDb.collection("feedback").doc("fb_extra").set({
      ...validFeedback,
      extraField: "hack",
    })
  );
  await assertFails(
    unauthDb.collection("feedback").doc("fb_future").set({
      ...validFeedback,
      createdAt: new Date(Date.now() + 60000),
    })
  );

  // Non-admins and unverified admin cannot get, list, update, or delete
  await assertFails(unauthDb.collection("feedback").get());
  await assertFails(unauthDb.collection("feedback").doc("fb_valid_1").get());
  await assertFails(aliceDb.collection("feedback").get());
  await assertFails(aliceDb.collection("feedback").doc("fb_valid_1").update({ status: "done", updatedAt: nowPast }));
  await assertFails(aliceDb.collection("feedback").doc("fb_valid_1").delete());
  await assertFails(unverifiedAdminDb.collection("feedback").get());

  // Verified admin can list, get, update status+updatedAt only, and delete
  await assertSucceeds(adminDb.collection("feedback").orderBy("createdAt", "desc").limit(200).get());
  await assertSucceeds(adminDb.collection("feedback").doc("fb_valid_1").get());
  await assertSucceeds(
    adminDb.collection("feedback").doc("fb_valid_1").update({
      status: "in_review",
      updatedAt: new Date(Date.now() - 500),
    })
  );
  // Admin cannot mutate text or use invalid status
  await assertFails(
    adminDb.collection("feedback").doc("fb_valid_1").update({
      text: "تم التعديل",
      updatedAt: new Date(Date.now() - 400),
    })
  );
  await assertFails(
    adminDb.collection("feedback").doc("fb_valid_1").update({
      status: "deleted",
      updatedAt: new Date(Date.now() - 400),
    })
  );
  await assertSucceeds(adminDb.collection("feedback").doc("fb_valid_1").delete());
});

test("Client errors (/client_errors): anonymous/auth error logging allowed; only verified admin can read/delete", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  const aliceDb = testEnv.authenticatedContext(ALICE_UID, {
    email: "alice@example.com",
    email_verified: true,
  }).firestore();
  const adminDb = testEnv.authenticatedContext("admin_uid", {
    email: "lwyrayd77@gmail.com",
    email_verified: true,
  }).firestore();
  const nowPast = new Date(Date.now() - 1000);

  const validErr = {
    type: "TypeError",
    message: "Cannot read properties of null",
    page: "playing",
    deviceId: "web_err_123456",
    createdAt: nowPast,
  };

  await assertSucceeds(unauthDb.collection("client_errors").doc("err_1").set(validErr));
  await assertSucceeds(aliceDb.collection("client_errors").doc("err_2").set(validErr));

  // Validation rejects oversized message, missing field, extra field, future timestamp
  await assertFails(
    unauthDb.collection("client_errors").doc("err_big").set({
      ...validErr,
      message: "x".repeat(301),
    })
  );
  await assertFails(
    unauthDb.collection("client_errors").doc("err_missing").set({
      type: "Error",
      message: "oops",
      deviceId: "web_err_123456",
      createdAt: nowPast,
    })
  );
  await assertFails(
    unauthDb.collection("client_errors").doc("err_extra").set({
      ...validErr,
      email: "leak@example.com",
    })
  );
  await assertFails(
    unauthDb.collection("client_errors").doc("err_future").set({
      ...validErr,
      createdAt: new Date(Date.now() + 60000),
    })
  );

  // Non-admin cannot read or delete; nobody can update
  await assertFails(unauthDb.collection("client_errors").get());
  await assertFails(aliceDb.collection("client_errors").get());
  await assertFails(aliceDb.collection("client_errors").doc("err_1").delete());
  await assertFails(adminDb.collection("client_errors").doc("err_1").update({ message: "edited" }));

  // Verified admin can list, get, and delete
  await assertSucceeds(adminDb.collection("client_errors").orderBy("createdAt", "desc").limit(200).get());
  await assertSucceeds(adminDb.collection("client_errors").doc("err_1").get());
  await assertSucceeds(adminDb.collection("client_errors").doc("err_1").delete());
});

test("Presenter rooms shared setup: status setup, role-scoped team setup edits, hostReady and player ready", async () => {
  const hostDb = testEnv.authenticatedContext(ALICE_UID, {
    firebase: { sign_in_provider: "google.com" },
  }).firestore();
  const redDb = testEnv.authenticatedContext("setup_red_1", {
    firebase: { sign_in_provider: "anonymous" },
  }).firestore();
  const blueDb = testEnv.authenticatedContext("setup_blue_1", {
    firebase: { sign_in_provider: "anonymous" },
  }).firestore();

  const CODE = "S7P2Q9";
  const nowPast = new Date(Date.now() - 2000);
  const hostRoomRef = hostDb.collection("presenter_rooms").doc(CODE);

  // Host creates lobby with hostReady: false
  await assertSucceeds(
    hostRoomRef.set({
      roomCode: CODE,
      hostUid: ALICE_UID,
      hostName: "المقدم",
      status: "lobby",
      presenceMode: "present",
      foulPenaltyEnabled: true,
      autoOpenBuzzer: true,
      allowMidGameJoin: false,
      memberUids: [ALICE_UID],
      redPlayerUids: [],
      bluePlayerUids: [],
      playerNames: [],
      kickedUids: [],
      redName: "الفريق الأول",
      blueName: "الفريق الثاني",
      redColor: "purple",
      blueColor: "lilac",
      redTone: "classic_low",
      blueTone: "crystal_bell",
      boardSize: 5,
      difficultyMode: "progressive",
      totalRounds: 1,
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
      createdAt: nowPast,
      updatedAt: nowPast,
      expireAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })
  );

  // Red and Blue players join lobby with ready: false
  const redBatch = redDb.batch();
  redBatch.update(redDb.collection("presenter_rooms").doc(CODE), {
    memberUids: [ALICE_UID, "setup_red_1"],
    redPlayerUids: ["setup_red_1"],
    bluePlayerUids: [],
    playerNames: ["سالم"],
    updatedAt: nowPast,
  });
  redBatch.set(redDb.collection("presenter_rooms").doc(CODE).collection("players").doc("setup_red_1"), {
    uid: "setup_red_1",
    name: "سالم",
    team: "red",
    connected: true,
    foulUntilMs: 0,
    kicked: false,
    ready: false,
    joinedAt: nowPast,
    lastSeenAt: nowPast,
  });
  await assertSucceeds(redBatch.commit());

  const blueBatch = blueDb.batch();
  blueBatch.update(blueDb.collection("presenter_rooms").doc(CODE), {
    memberUids: [ALICE_UID, "setup_red_1", "setup_blue_1"],
    redPlayerUids: ["setup_red_1"],
    bluePlayerUids: ["setup_blue_1"],
    playerNames: ["سالم", "نورة"],
    updatedAt: nowPast,
  });
  blueBatch.set(blueDb.collection("presenter_rooms").doc(CODE).collection("players").doc("setup_blue_1"), {
    uid: "setup_blue_1",
    name: "نورة",
    team: "blue",
    connected: true,
    foulUntilMs: 0,
    kicked: false,
    ready: false,
    joinedAt: nowPast,
    lastSeenAt: nowPast,
  });
  await assertSucceeds(blueBatch.commit());

  // Host transitions room lobby -> setup
  await assertSucceeds(hostRoomRef.update({ status: "setup", hostReady: false, updatedAt: nowPast }));

  // Host can update presenceMode during setup
  await assertSucceeds(hostRoomRef.update({ presenceMode: "absent", updatedAt: nowPast }));
  await assertSucceeds(hostRoomRef.update({ presenceMode: "present", updatedAt: nowPast }));

  // Red player can update ONLY red team setup fields; cannot steal blue color or edit global/blue settings
  await assertSucceeds(
    redDb.collection("presenter_rooms").doc(CODE).update({
      redName: "الصقور",
      redColor: "orange",
      redTone: "deep_horn",
      updatedAt: nowPast,
    })
  );
  await assertFails(
    redDb.collection("presenter_rooms").doc(CODE).update({
      redColor: "lilac", // blue's current color
      updatedAt: nowPast,
    })
  );
  await assertFails(
    redDb.collection("presenter_rooms").doc(CODE).update({
      blueName: "قرصنة",
      updatedAt: nowPast,
    })
  );
  await assertFails(
    redDb.collection("presenter_rooms").doc(CODE).update({
      boardSize: 7,
      updatedAt: nowPast,
    })
  );

  // Blue player can update blue team setup fields
  await assertSucceeds(
    blueDb.collection("presenter_rooms").doc(CODE).update({
      blueName: "النسور",
      blueColor: "teal",
      blueTone: "chime_dual",
      updatedAt: nowPast,
    })
  );

  // Players and host can toggle their own ready flags; player cannot toggle other player's ready
  await assertSucceeds(
    redDb.collection("presenter_rooms").doc(CODE).collection("players").doc("setup_red_1").update({
      ready: true,
      lastSeenAt: nowPast,
    })
  );
  await assertFails(
    redDb.collection("presenter_rooms").doc(CODE).collection("players").doc("setup_blue_1").update({
      ready: true,
      lastSeenAt: nowPast,
    })
  );
  await assertSucceeds(
    blueDb.collection("presenter_rooms").doc(CODE).collection("players").doc("setup_blue_1").update({
      ready: true,
      lastSeenAt: nowPast,
    })
  );
  await assertSucceeds(hostRoomRef.update({ hostReady: true, updatedAt: nowPast }));

  // Host can reset player ready flag
  await assertSucceeds(
    hostRoomRef.collection("players").doc("setup_red_1").update({
      ready: false,
      lastSeenAt: nowPast,
    })
  );

  // Host starts match -> presenceMode is now locked
  await assertSucceeds(hostRoomRef.update({ status: "playing", hostReady: false, updatedAt: nowPast }));
  await assertFails(hostRoomRef.update({ presenceMode: "absent", updatedAt: nowPast }));
  await assertFails(
    redDb.collection("presenter_rooms").doc(CODE).update({
      redName: "تعديل ممنوع أثناء اللعب",
      updatedAt: nowPast,
    })
  );
});
