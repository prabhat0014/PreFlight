// Structured JSON logs on stdout/stderr (collected by CloudWatch through the awslogs driver).
// Never pass tokens, passwords or request bodies to these functions.
export function log(level, msg, fields = {}) {
  const line = JSON.stringify({ time: new Date().toISOString(), level, msg, ...fields });
  (level === 'error' ? process.stderr : process.stdout).write(`${line}\n`);
}

export function requestLogger(req, res, next) {
  if (req.path === '/api/health') return next(); // ALB health checks would flood the log
  const started = Date.now();
  res.on('finish', () => {
    log('info', 'request', {
      method: req.method,
      path: req.path,
      status: res.statusCode,
      ms: Date.now() - started
    });
  });
  next();
}
