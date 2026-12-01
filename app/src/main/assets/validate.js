/**
 * أداة التحقق الذاتي من بنك الأسئلة (validateBank)
 * تعمل في المتصفح (عبر window.validateBank) أو عبر Node.js مباشرة لفحص جميع ملفات bank-01.js .. bank-10.js
 */
(function (root) {
  const LETTERS = [
    "أ","ب","ت","ث","ج","ح","خ","د","ذ","ر","ز","س","ش","ص",
    "ض","ط","ظ","ع","غ","ف","ق","ك","ل","م","ن","ه","و","ي"
  ];

  const CATEGORIES = [
    "تاريخ إسلامي","تاريخ عالمي","جغرافيا ودول وعواصم","علوم وطبيعة",
    "فضاء وفلك","جسم الإنسان والطب","دين وسيرة","أدب وشعر عربي",
    "لغة وأمثال","رياضة وكرة قدم","فن وسينما ومسلسلات","موسيقى وغناء",
    "تقنية وإنترنت","اختراعات واكتشافات","طعام ومطابخ","حيوانات ونباتات",
    "مشاهير وشخصيات","اقتصاد وأعمال","ثقافة عامة ومنوعات","ألغاز وذكاء"
  ];

  const ALLOWED_TYPES = ["مباشر", "أكمل الناقص", "من أنا؟", "ما المقصود"];

  function normalizeArabicChar(ch) {
    if (!ch) return "";
    if (ch === "ا" || ch === "إ" || ch === "آ" || ch === "أ" || ch === "ٱ") return "أ";
    if (ch === "ة") return "ه";
    if (ch === "ى") return "ي";
    return ch;
  }

  function normalizeText(text) {
    return String(text || "")
      .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
      .replace(/[أإآٱ]/g, "ا")
      .replace(/ى/g, "ي")
      .replace(/ة/g, "ه")
      .replace(/[^\u0621-\u064Aa-zA-Z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function stripAl(w) {
    return w.length > 3 && w.startsWith("ال") ? w.slice(2) : w;
  }

  function hasAnswerLeak(question, answer) {
    const ansWords = normalizeText(answer).split(" ").map(stripAl).filter(w => w.length >= 3);
    const qWords = normalizeText(question).split(" ").map(stripAl);
    for (const aw of ansWords) {
      if (qWords.some(qw => qw === aw || (aw.length >= 4 && qw.includes(aw)))) {
        return aw;
      }
    }
    return null;
  }

  function extractFirstLetter(text) {
    if (!text || typeof text !== "string") return "";
    let s = text.trim().replace(/[\u064B-\u065F\u0670\u0640]/g, "");
    if (s.startsWith("ال") && s.length > 3) {
      s = s.slice(2);
    }
    return normalizeArabicChar(s.charAt(0));
  }

  function validateBank(bank) {
    const list = Array.isArray(bank) ? bank : (root.QBANK || []);
    const errors = [];
    const seenIds = new Set();
    const seenQuestions = new Set();
    const seenAnswers = new Map();

    const byLetter = {};
    const byCategory = {};
    const diffByLetter = {};
    const matrix = {};

    LETTERS.forEach(l => {
      byLetter[l] = 0;
      diffByLetter[l] = { 1: 0, 2: 0, 3: 0 };
      matrix[l] = {};
      CATEGORIES.forEach(c => { matrix[l][c] = 0; });
    });
    CATEGORIES.forEach(c => { byCategory[c] = 0; });

    list.forEach((q, idx) => {
      const tag = `#${idx} (${q && q.id ? q.id : "no-id"})`;
      const required = ["id", "letter", "category", "difficulty", "type", "question", "answer", "alt"];
      for (const field of required) {
        if (q[field] === undefined || q[field] === null || q[field] === "") {
          errors.push(`${tag}: حقل مفقود (${field})`);
        }
      }
      if (!Array.isArray(q.alt)) {
        errors.push(`${tag}: حقل alt يجب أن يكون مصفوفة`);
      }
      if (!LETTERS.includes(q.letter)) {
        errors.push(`${tag}: حرف غير صالح (${q.letter})`);
      }
      if (!CATEGORIES.includes(q.category)) {
        errors.push(`${tag}: مجال غير معروف (${q.category})`);
      }
      if (![1, 2, 3].includes(Number(q.difficulty))) {
        errors.push(`${tag}: صعوبة غير صالحة (${q.difficulty})`);
      }
      if (!ALLOWED_TYPES.includes(q.type)) {
        errors.push(`${tag}: نوع سؤال غير معتمد (${q.type})`);
      }

      if (seenIds.has(q.id)) {
        errors.push(`${tag}: تكرار المعرف id=${q.id}`);
      }
      seenIds.add(q.id);

      const qNorm = String(q.question || "").trim();
      if (seenQuestions.has(qNorm)) {
        errors.push(`${tag}: سؤال مكرر -> ${qNorm}`);
      }
      seenQuestions.add(qNorm);

      const ansKey = normalizeText(q.answer).split(" ").map(stripAl).join(" ");
      if (ansKey) {
        if (seenAnswers.has(ansKey)) {
          errors.push(`${tag}: إجابة مكررة (${q.answer}) مع ${seenAnswers.get(ansKey)}`);
        } else {
          seenAnswers.set(ansKey, q.id);
        }
      }

      const leakedWord = hasAnswerLeak(q.question, q.answer);
      if (leakedWord) {
        errors.push(`${tag}: تسريب الإجابة في نص السؤال (${leakedWord}) -> الإجابة "${q.answer}"`);
      }

      const firstL = extractFirstLetter(q.answer);
      if (firstL !== q.letter) {
        errors.push(`${tag}: عدم تطابق الحرف! المتوقع (${q.letter}) ولكن الإجابة "${q.answer}" تبدأ بـ (${firstL})`);
      }

      if (byLetter[q.letter] !== undefined) byLetter[q.letter]++;
      if (diffByLetter[q.letter] && diffByLetter[q.letter][Number(q.difficulty)] !== undefined) {
        diffByLetter[q.letter][Number(q.difficulty)]++;
      }
      if (byCategory[q.category] !== undefined) byCategory[q.category]++;
      if (matrix[q.letter] && matrix[q.letter][q.category] !== undefined) {
        matrix[q.letter][q.category]++;
      }
    });

    const lowLetters = LETTERS.filter(l => byLetter[l] < 50).map(l => `${l}:${byLetter[l]}`);
    const lowDiffLetters = LETTERS.filter(l => diffByLetter[l][1] < 10 || diffByLetter[l][2] < 10 || diffByLetter[l][3] < 5)
      .map(l => `${l}(${diffByLetter[l][1]}/${diffByLetter[l][2]}/${diffByLetter[l][3]})`);
    const lowCells = [];
    LETTERS.forEach(l => {
      CATEGORIES.forEach(c => {
        if (matrix[l][c] < 2) lowCells.push(`${l}×${c}:${matrix[l][c]}`);
      });
    });

    const report = {
      total: list.length,
      errorCount: errors.length,
      errorsSample: errors.slice(0, 30),
      byLetter,
      diffByLetter,
      lowDiffLetters,
      byCategory,
      lowLettersCount: lowLetters.length,
      lowLetters,
      lowCellsCount: lowCells.length,
      lowCellsSample: lowCells.slice(0, 20)
    };

    console.log("====== تقرير فحص بنك الأسئلة (validateBank) ======");
    console.log("إجمالي الأسئلة:", report.total);
    console.log("عدد الأخطاء:", report.errorCount);
    if (errors.length) console.warn("عينة أخطاء:", report.errorsSample);
    console.log("التوزيع حسب المجال:", byCategory);
    console.log("التوزيع حسب الحرف:", byLetter);
    console.log("توزيع الصعوبة حسب الحرف:", diffByLetter);
    console.log("حروف أقل من 50 سؤالاً:", lowLetters.length, lowLetters);
    console.log("حروف تحتاج توازن صعوبة:", lowDiffLetters.length, lowDiffLetters);
    console.log("خلايا (حرف × مجال) أقل من سؤالين:", lowCells.length);
    return report;
  }

  root.validateBank = validateBank;

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { validateBank, extractFirstLetter, LETTERS, CATEGORIES };
    if (require.main === module) {
      const fs = require("fs");
      const path = require("path");
      global.window = global;
      global.QBANK = [];
      for (let i = 1; i <= 10; i++) {
        const fname = `bank-${String(i).padStart(2, "0")}.js`;
        const fpath = path.join(__dirname, fname);
        if (fs.existsSync(fpath)) {
          require(fpath);
        }
      }
      const res = validateBank(global.QBANK);
      if (res.errorCount > 0 || res.total < 3000) {
        process.exitCode = 1;
      }
    }
  }
})(typeof window !== "undefined" ? window : globalThis);
