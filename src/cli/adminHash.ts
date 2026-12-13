import bcrypt from "bcryptjs";

// Make the value for ADMIN_PASSWORD_HASH:   npm run admin:hash -- "a long password"
// Also prints a fresh ADMIN_SESSION_SECRET. Nothing is stored; copy the lines into the server's environment.
import { randomBytes } from "crypto";

const password = process.argv[2];
if (!password || password.length < 12) {
  console.error('Give a password of at least 12 characters:  npm run admin:hash -- "a long password"');
  process.exit(1);
}
console.log(`ADMIN_PASSWORD_HASH=${bcrypt.hashSync(password, 12)}`);
console.log(`ADMIN_SESSION_SECRET=${randomBytes(32).toString("hex")}`);
