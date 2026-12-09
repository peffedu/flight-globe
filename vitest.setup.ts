// Unit tests never validate the real process env: env tests call parseEnv() with explicit input.
process.env.SKIP_ENV_VALIDATION ??= '1';
