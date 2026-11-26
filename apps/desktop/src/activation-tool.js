'use strict'

const form = document.querySelector('#activation-form')
const deviceIdInput = document.querySelector('#device-id')
const activationCodeInput = document.querySelector('#activation-code')
const codeSection = document.querySelector('#code-section')
const error = document.querySelector('#form-error')
const issueButton = document.querySelector('#issue-button')
const copyButton = document.querySelector('#copy-button')
const copyStatus = document.querySelector('#copy-status')

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  error.hidden = true
  copyStatus.hidden = true
  codeSection.hidden = true
  issueButton.disabled = true

  try {
    activationCodeInput.value = await window.metrivoActivationTool.issueCode(deviceIdInput.value)
    codeSection.hidden = false
  } catch (reason) {
    error.textContent = reason instanceof Error ? reason.message : 'تعذر إصدار كود التفعيل.'
    error.hidden = false
  } finally {
    issueButton.disabled = false
  }
})

copyButton.addEventListener('click', async () => {
  copyStatus.hidden = true
  try {
    await window.metrivoActivationTool.copyCode(activationCodeInput.value)
    copyStatus.textContent = 'تم نسخ الكود. أرسله لصاحب الجهاز.'
    copyStatus.hidden = false
  } catch (reason) {
    error.textContent = reason instanceof Error ? reason.message : 'تعذر نسخ كود التفعيل.'
    error.hidden = false
  }
})
