@rem Started hidden by the "Card Bot" scheduled task; output goes to bot.log.
@cd /d "%~dp0"
@node --env-file=.env index.js >> bot.log 2>&1
