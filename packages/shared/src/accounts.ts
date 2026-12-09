// Users and login.
import { z } from 'zod';

const username = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9._-]{2,32}$/, 'Usernames are 2-32 letters, numbers, dots, dashes or underscores.');
// Long passphrases welcome; 200 is just a sanity cap.
const password = z.string().min(8, 'Passwords need at least 8 characters.').max(200);
const displayName = z.string().trim().min(1).max(60);

export const ROLES = ['admin', 'member'] as const;
export type Role = (typeof ROLES)[number];

export const loginSchema = z.object({ username, password: z.string().min(1).max(200) });
export const setupSchema = z.object({ username, display_name: displayName, password });
export const changePasswordSchema = z.object({ current_password: z.string().min(1).max(200), new_password: password });
export const createUserSchema = z.object({ username, display_name: displayName, password, role: z.enum(ROLES).default('member') });
/** Admin edits to someone else. Every field optional. */
export const updateUserSchema = z.object({
  display_name: displayName.optional(),
  role: z.enum(ROLES).optional(),
  password: password.optional(),
  disabled: z.boolean().optional(),
});
export type CreateUserInput = z.infer<typeof createUserSchema>;
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export interface User {
  id: string;
  username: string;
  display_name: string;
  role: Role;
  /** Disabled users can't log in; their old records still show their name. */
  disabled: boolean;
}

export interface AuthStatus {
  /** True on a brand-new install: nobody has a password yet. */
  setup_needed: boolean;
  user: User | null;
}
