'use strict'

const form = document.querySelector('#server-form')
const modeSetupPage = document.querySelector('#mode-setup-page')
const localOwnerPage = document.querySelector('#local-owner-page')
const setupTitle = document.querySelector('#setup-title')
const setupIntro = document.querySelector('#setup-intro')
const serverFields = document.querySelector('#server-fields')
const localFields = document.querySelector('#local-fields')
const activationFields = document.querySelector('#activation-fields')
const localReadyNote = document.querySelector('#local-ready-note')
const serverInput = document.querySelector('#server-url')
const deviceIdInput = document.querySelector('#device-id')
const activationCodeInput = document.querySelector('#activation-code')
const requestActivationCodeButton = document.querySelector('#request-activation-code')
const activationCodeStatus = document.querySelector('#activation-code-status')
const ownerEmailInput = document.querySelector('#owner-email')
const ownerUsernameInput = document.querySelector('#owner-username')
const ownerPasswordInput = document.querySelector('#owner-password')
const storeNameInput = document.querySelector('#store-name')
const branchNameInput = document.querySelector('#branch-name')
const ownerNameInput = document.querySelector('#owner-name')
const ownerNote = document.querySelector('#owner-note')
const error = document.querySelector('#form-error')
const formStatus = document.querySelector('#form-status')
const button = document.querySelector('#submit-button')
const securityNote = document.querySelector('#security-note')
const modeInputs = [...document.querySelectorAll('input[name="mode"]')]

let localOwnerCreated = false
let localActivated = false

function selectedMode() {
  return modeInputs.find((input) => input.checked)?.value ?? ''
}

function updateModeFields() {
  const mode = selectedMode()
  const ownerSetupActive = mode === 'local' && localActivated && !localOwnerCreated
  modeSetupPage.hidden = ownerSetupActive
  localOwnerPage.hidden = !ownerSetupActive
  serverFields.hidden = mode !== 'server'
  localFields.hidden = mode !== 'local'
  serverInput.required = mode === 'server'
  serverInput.disabled = mode !== 'server'
  activationFields.hidden = mode !== 'local' || localActivated
  activationCodeInput.required = mode === 'local' && !localActivated
  activationCodeInput.disabled = mode !== 'local' || localActivated
  requestActivationCodeButton.disabled = mode !== 'local' || localActivated
  localReadyNote.hidden = mode !== 'local' || !localActivated || !localOwnerCreated
  localReadyNote.textContent = localOwnerCreated
    ? `حساب المحل جاهز${ownerUsernameInput.value ? ` باسم المستخدم ${ownerUsernameInput.value}` : ''}. البيانات محفوظة على هذا الجهاز.`
    : ''
  ownerUsernameInput.required = ownerSetupActive
  ownerEmailInput.required = ownerSetupActive
  ownerPasswordInput.required = ownerSetupActive
  storeNameInput.required = ownerSetupActive
  branchNameInput.required = ownerSetupActive
  ownerUsernameInput.disabled = !ownerSetupActive
  ownerEmailInput.disabled = !ownerSetupActive
  ownerPasswordInput.disabled = !ownerSetupActive
  storeNameInput.disabled = !ownerSetupActive
  branchNameInput.disabled = !ownerSetupActive
  ownerNameInput.disabled = !ownerSetupActive
  setupTitle.textContent = ownerSetupActive
    ? 'إعداد المحل وحساب الدخول'
    : 'اختار طريقة تشغيل Metrivo'
  setupIntro.textContent = ownerSetupActive
    ? 'اكتب بيانات المحل واسم المستخدم الفريد؛ هنعيد تشغيل Metrivo بعد إنشاء قاعدة البيانات.'
    : 'اختار طريقة التشغيل. وضع لوكال يحفظ بيانات محل واحد على هذا الجهاز، ووضع السيرفر يربط الأجهزة ببيانات مشتركة.'
  button.textContent = ownerSetupActive ? 'إنشاء المحل وقاعدة البيانات' : 'حفظ وتشغيل Metrivo'
  securityNote.textContent = mode === 'server'
    ? 'لأمان حسابك، يقبل التطبيق روابط HTTPS فقط، باستثناء localhost للتطوير.'
    : 'تفعيل Local يحتاج الإنترنت لطلب الرمز أول مرة فقط؛ بعد حفظ الرخصة يعمل دون إنترنت.'
}

modeInputs.forEach((input) => input.addEventListener('change', updateModeFields))

requestActivationCodeButton.addEventListener('click', async () => {
  requestActivationCodeButton.disabled = true
  activationCodeStatus.textContent = 'جاري إرسال الرمز...'
  try {
    await window.metrivoDesktopSetup.requestActivationCode(deviceIdInput.value)
    activationCodeStatus.textContent = 'تم إرسال الرمز إلى بريد المالك. صالح لمدة 5 دقائق ويُستخدم مرة واحدة.'
  } catch (reason) {
    activationCodeStatus.textContent = reason instanceof Error
      ? reason.message
      : 'تعذر إرسال رمز التفعيل.'
  } finally {
    requestActivationCodeButton.disabled = selectedMode() !== 'local' || localActivated
  }
})

window.metrivoDesktopSetup.getSetupState()
  .then((state) => {
    if (state.mode) {
      const currentMode = modeInputs.find((input) => input.value === state.mode)
      if (currentMode) currentMode.checked = true
    }
    serverInput.value = state.serverUrl ?? ''
    deviceIdInput.value = state.localDeviceId ?? ''
    localActivated = Boolean(state.localActivated)
    localOwnerCreated = Boolean(state.localOwnerCreated)
    ownerEmailInput.value = state.localOwnerEmail ?? ''
    ownerUsernameInput.value = state.localOwnerUsername ?? ''
    ownerNameInput.value = state.localOwnerName ?? ''
    storeNameInput.value = state.localStoreName ?? ''
    branchNameInput.value = state.localBranchName ?? ''
    updateModeFields()
  })
  .catch((reason) => {
    error.textContent = reason instanceof Error ? reason.message : 'تعذر تحميل إعداد التشغيل.'
    error.hidden = false
  })

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  error.hidden = true
  formStatus.hidden = true
  formStatus.textContent = ''
  button.disabled = true
  button.textContent = selectedMode() === 'local'
    ? 'جاري تجهيز قاعدة البيانات وتشغيل Metrivo...'
    : 'جاري الاتصال بالسيرفر...'

  try {
    const result = await window.metrivoDesktopSetup.saveConfiguration({
      mode: selectedMode(),
      serverUrl: serverInput.value,
      activationCode: activationCodeInput.value,
      ownerEmail: ownerEmailInput.value,
      ownerUsername: ownerUsernameInput.value,
      ownerPassword: ownerPasswordInput.value,
      ownerName: ownerNameInput.value,
      storeName: storeNameInput.value,
      branchName: branchNameInput.value,
    })
    if (result?.activationRequired) {
      localActivated = true
      activationCodeInput.value = ''
      activationCodeStatus.textContent = ''
      updateModeFields()
      button.disabled = false
      return
    }
    if (result?.restartRequired) {
      formStatus.textContent = 'تم تجهيز قاعدة البيانات المحلية. هيتم إعادة تشغيل Metrivo دلوقتي...'
      formStatus.hidden = false
      button.textContent = 'جارٍ إعادة تشغيل Metrivo...'
      setTimeout(() => window.metrivoDesktopSetup.restartAfterLocalSetup(), 1200)
      return
    }
    window.metrivoDesktopSetup.finishSetup()
  } catch (reason) {
    error.textContent = reason instanceof Error ? reason.message : 'تعذر حفظ إعداد التشغيل.'
    error.hidden = false
    button.disabled = false
    button.textContent = localOwnerPage.hidden
      ? 'حفظ وتشغيل Metrivo'
      : 'إنشاء المحل وقاعدة البيانات'
  }
})
