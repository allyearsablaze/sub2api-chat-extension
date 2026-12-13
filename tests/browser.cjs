async function launchBrowser(chromium) {
  try {
    return await chromium.launch({ headless: true })
  } catch (error) {
    if (!/Executable doesn't exist/.test(String(error?.message || error))) throw error
    return chromium.launch({ channel: 'chrome', headless: true })
  }
}

module.exports = { launchBrowser }
