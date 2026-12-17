import { z } from 'zod'

function passwordIssue(value: string) {
  if (!value) return 'Password is required'
  if (value.length < 12) return 'Password must be at least 12 characters long'
  if ((value.match(/\d/g) || []).length < 2) return 'Password must contain at least 2 digits'
  if ((value.match(/[A-Z]/g) || []).length < 2) return 'Password must contain at least 2 uppercase letters'
  if ((value.match(/[a-z]/g) || []).length < 2) return 'Password must contain at least 2 lowercase letters'
  if (!/[!@#$%^&*()\-_ =+\[\]{}|;:,.<>?/~`]/.test(value)) {
    return 'Password must contain at least one special character'
  }
}

export const passwordValidation = z.string().refine(
  value => passwordIssue(value) === undefined,
  value => ({ message: passwordIssue(value) ?? 'Invalid password' }),
)
