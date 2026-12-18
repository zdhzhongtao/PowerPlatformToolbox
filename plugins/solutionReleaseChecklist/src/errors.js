'use strict';

/** Shared error type so the CLI can map failures to exit codes. */
class InputError extends Error {
  constructor(code, message, hint) {
    super(message);
    this.name = 'InputError';
    this.code = code;
    this.hint = hint || null;
  }
}

module.exports = { InputError };
