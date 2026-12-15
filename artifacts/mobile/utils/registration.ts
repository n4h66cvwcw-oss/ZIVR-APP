export type RegistrationOptions = {
  displayName: string;
  username?: string;
  phone?: string;
  avatar?: string;
  statusMessage?: string;
  preferredLanguage?: string;
  ageConfirmed13Plus?: true;
};

export function canSubmitSignup(ageConfirmed13Plus: boolean): boolean {
  return ageConfirmed13Plus === true;
}

export function normalizeRegistrationLanguage(primaryLanguage?: string): string | undefined {
  return primaryLanguage?.trim() || undefined;
}

export function buildRegistrationOptions(input: {
  displayName: string;
  username?: string;
  phone?: string;
  avatar?: string;
  statusMessage?: string;
  primaryLanguage?: string;
  ageConfirmed13Plus?: boolean;
}): RegistrationOptions {
  return {
    displayName: input.displayName,
    username: input.username,
    phone: input.phone,
    avatar: input.avatar,
    statusMessage: input.statusMessage,
    preferredLanguage: normalizeRegistrationLanguage(input.primaryLanguage),
    ...(input.ageConfirmed13Plus === true ? { ageConfirmed13Plus: true as const } : {}),
  };
}

/**
 * Only defined values are sent when a recovered, authenticated account is
 * updated. In particular, an absent local language must not overwrite the
 * existing language on that account's server record.
 */
export function buildRecoveredAccountUpdate(input: RegistrationOptions): RegistrationOptions {
  return {
    displayName: input.displayName,
    ...(input.username !== undefined ? { username: input.username } : {}),
    ...(input.phone !== undefined ? { phone: input.phone } : {}),
    ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
    ...(input.statusMessage !== undefined ? { statusMessage: input.statusMessage } : {}),
    ...(input.preferredLanguage !== undefined
      ? { preferredLanguage: input.preferredLanguage }
      : {}),
  };
}