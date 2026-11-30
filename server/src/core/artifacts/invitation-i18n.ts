import en from './invitation-i18n/en.json';
import ru from './invitation-i18n/ru.json';
import sv from './invitation-i18n/sv.json';
import es from './invitation-i18n/es.json';
import type { Env } from '../types';

export const invitationCatalogs = { en, ru, sv, es };
export type InvitationLanguage = keyof typeof invitationCatalogs;

export function invitationLanguage(request: Request, env: Env): InvitationLanguage {
  const configured = (env.WEB_LANGUAGES || 'en,ru,sv,es').split(',').map(s => s.trim());
  const requested = [new URL(request.url).searchParams.get('lang'),
    ...(request.headers.get('Accept-Language') || '').split(',').map(s => s.split(';')[0].trim().split('-')[0])];
  return requested.find((lang): lang is InvitationLanguage => !!lang && configured.includes(lang)
    && Object.hasOwn(invitationCatalogs, lang)) ?? 'en';
}
