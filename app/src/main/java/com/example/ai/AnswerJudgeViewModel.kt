package com.example.ai

import android.util.Log
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.google.firebase.Firebase
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.Schema
import com.google.firebase.ai.type.generationConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import org.json.JSONObject

private const val TAG = "AnswerJudgeVM"

sealed interface JudgeUiState {
  data object Idle : JudgeUiState

  data class Judging(val requestId: String) : JudgeUiState

  data class Success(
    val requestId: String,
    val isCorrect: Boolean,
    val reason: String,
  ) : JudgeUiState

  data class Error(
    val requestId: String,
    val message: String,
  ) : JudgeUiState
}

class AnswerJudgeViewModel : ViewModel() {

  private val judgeSchema =
    Schema.obj(
      properties =
        mapOf(
          "isCorrect" to
            Schema.boolean(
              description =
                "true إذا كانت إجابة اللاعب صحيحة ومطابقة للحرف المطلوب، وfalse إذا كانت خاطئة أو مخالفة للحرف أو عامة جداً."
            ),
          "reason" to
            Schema.string(
              description = "سبب موجز جداً بالعربية لقرار التحكيم في جملة قصيرة واحدة."
            ),
        ),
    )

  private val model by lazy {
    Firebase.ai.generativeModel(
      modelName = "gemini-3.8-flash",
      generationConfig =
        generationConfig {
          responseMimeType = "application/json"
          responseSchema = judgeSchema
          temperature = 0.0f
          maxOutputTokens = 256
        },
    )
  }

  private val _uiState = MutableStateFlow<JudgeUiState>(JudgeUiState.Idle)
  val uiState: StateFlow<JudgeUiState> = _uiState.asStateFlow()

  fun judgeOnlineAnswer(
    requestId: String,
    letter: String,
    questionText: String,
    referenceAnswer: String,
    alternatives: List<String>,
    typedAnswer: String,
  ) {
    viewModelScope.launch {
      _uiState.value = JudgeUiState.Judging(requestId)
      try {
        val cleanAlts = alternatives.filter { it.isNotBlank() }.distinct()
        val altsText = if (cleanAlts.isNotEmpty()) cleanAlts.joinToString(" | ") else "لا يوجد"
        val prompt =
          """
          أنت حَكَم ذكي وصارم في لعبة المسابقات العربية «خلية الحروف».
          مهمتك تقييم إجابة اللاعب أونلاين بدقة تامة.

          البيانات:
          - الحرف المطلوب للخلية: ($letter)
          - نص السؤال: $questionText
          - الإجابة النموذجية: $referenceAnswer
          - إجابات بديلة معروفة: $altsText
          - إجابة اللاعب: $typedAnswer

          قواعد التحكيم الصارمة:
          1) شرط الحرف الأساسي: يجب أن تبدأ إجابة اللاعب بالحرف ($letter) (مع تجاهل «ال» التعريف والتشكيل والاختلافات المعتادة بين أ/إ/آ/ا وة/ه وى/ي). إذا خالفت الحرف فارفضها فوراً (isCorrect = false).
          2) القبول بالمعنى أو البدائل الصحيحة: اقبل الإجابة (isCorrect = true) إذا كانت تبدأ بالحرف ($letter) وتنطبق صحةً ودقةً على جميع شروط نص السؤال، حتى لو اختلفت عن الإجابة النموذجية، ويشمل ذلك:
             - أي إجابة أخرى صحيحة علمياً أو تاريخياً أو رياضياً وتستوفي كامل تفاصيل السؤال والحرف ($letter) دون مخالفة أي قيد في السؤال.
             - الاسم الشهير أو اللقب المختصر (مثل «ميسي» لـ «ليونيل ميسي» إذا كان الحرف م، أو «نيوتن» لـ «إسحاق نيوتن» إذا كان الحرف ن).
             - المرادفات العربية الصحيحة أو التعريب المتعارف عليه بشرط بدء الكلمة بالحرف ($letter).
             - الأخطاء الإملائية البسيطة غير المقصودة (مثل الهمزات، التاء المربوطة/الهاء، الألف المقصورة/الياء، أو حرف علة ناقص/زائد لا يغيّر المعنى).
          3) الرفض الحتمي (isCorrect = false):
             - إذا كانت تدل على شخص أو مكان أو مفهوم مختلف تماماً أو معلومة خاطئة.
             - إذا كانت كلمة عامة مبهمة وحدها لا تحدد الإجابة (مثل «مدينة» أو «عالم» أو «جبل» أو «نهر» أو «قانون» دون تمييز).
             - إذا تضمنت أكثر من تخمين في نفس الوقت (مثل «س أو ص»).
          """.trimIndent()

        val response =
          withTimeout(45_000L) {
            model.generateContent(prompt)
          }

        val jsonText =
          response.text?.takeIf { it.isNotBlank() }
            ?: throw IllegalStateException("لم يُرجع الذكاء الاصطناعي نتيجة صالحة.")

        val json = JSONObject(jsonText)
        val isCorrect = json.getBoolean("isCorrect")
        val reason = json.optString("reason", "")

        _uiState.value =
          JudgeUiState.Success(
            requestId = requestId,
            isCorrect = isCorrect,
            reason = reason,
          )
      } catch (e: TimeoutCancellationException) {
        Log.e(TAG, "AI answer judging timed out", e)
        _uiState.value =
          JudgeUiState.Error(
            requestId = requestId,
            message = "انتهت مهلة التحقق بالذكاء الاصطناعي. أعد المحاولة.",
          )
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        Log.e(TAG, "AI answer judging failed", e)
        _uiState.value =
          JudgeUiState.Error(
            requestId = requestId,
            message = e.localizedMessage ?: "تعذّر التحقق من الإجابة عبر الذكاء الاصطناعي.",
          )
      }
    }
  }

  fun clearResult() {
    _uiState.value = JudgeUiState.Idle
  }
}
