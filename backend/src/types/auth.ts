export interface UserSession {
  id: string;
  displayName: string;
  email: string;
  /** How the account signs in: linked to Microsoft Entra, or email and password only. */
  authProvider?: 'microsoft' | 'password';
}

export interface JwtPayload {
  id: string;
  displayName: string;
  email: string;
  iat?: number;
  exp?: number;
}

declare global {
  namespace Express {
    interface User extends UserSession {}
  }
}
