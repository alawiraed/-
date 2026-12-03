const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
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


