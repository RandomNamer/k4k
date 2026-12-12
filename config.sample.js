module.exports = {
  // Komga server configuration
  // Replace with your Komga server URL and port
  KOMGA_API: 'http://YOUR_KOMGA_SERVER:25600/api/v1',

  // API Token - Generate this in Komga → Settings → Security → API Keys
  // Replace with your actual API key
  TOKEN: 'YOUR_API_KEY_HERE',

  // Server port (optional - defaults to 3000)
  PORT: 3000,

  // Enable verbose logging (debug level) - defaults to false
  VERBOSE_LOGS: false,

  // Slow request reporting threshold in milliseconds (optional - defaults to 1000ms)
  // Requests taking longer than this will be logged regardless of VERBOSE_LOGS setting
  SLOW_REQUEST_THRESHOLD: 1000,

  // Custom User-Agent patterns for E-Ink device detection (optional)
  // Add regex patterns (strings) or exact strings to match against User-Agent headers
  // Examples:
  //   ['my-custom-device', 'special-browser/1.0']
  //   ['/custom.*device/i']  // regex pattern (case-insensitive)
  CUSTOM_EINK_UA_PATTERNS: []
};
