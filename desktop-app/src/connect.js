'use strict'
const form = document.getElementById('form')
const input = document.getElementById('where')
const button = document.getElementById('go')
const error = document.getElementById('error')

form.addEventListener('submit', async (event) => {
  event.preventDefault()
  error.textContent = ''
  button.disabled = true
  button.textContent = 'Connecting…'
  const result = await window.bidexactDesktop.connect(input.value)
  // On success the window moves on to the portal by itself.
  if (!result.ok) { error.textContent = result.error; button.disabled = false; button.textContent = 'Connect' }
})
