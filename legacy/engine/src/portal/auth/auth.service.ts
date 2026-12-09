import { config } from '../../config/config.js';

export class AuthService {
  validateCredentials(username: string, password: string): boolean {
    return (
      username === config.PORTAL_ADMIN_USER &&
      password.length > 0 &&
      password === config.PORTAL_ADMIN_PASSWORD
    );
  }
}
