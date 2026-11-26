import React from 'react';
import { MapPin, Eye, HelpCircle, CheckCircle, LifeBuoy } from 'lucide-react';
import i18n from '../i18n';

export type PingSignalType = 'here' | 'look' | 'question' | 'done' | 'help';

export interface PingSignalDef {
  id: PingSignalType;
  labelKey: string;
  angleDeg: number;
}

export const PING_SIGNALS: PingSignalDef[] = [
  { id: 'here', labelKey: 'ping.signals.here', angleDeg: -90 },
  { id: 'look', labelKey: 'ping.signals.look', angleDeg: -18 },
  { id: 'question', labelKey: 'ping.signals.question', angleDeg: 54 },
  { id: 'done', labelKey: 'ping.signals.done', angleDeg: 126 },
  { id: 'help', labelKey: 'ping.signals.help', angleDeg: 198 },
];

const VALID_PING_SIGNALS = new Set<PingSignalType>([
  'here',
  'look',
  'question',
  'done',
  'help',
]);

export function parsePingSignal(raw: unknown): PingSignalType {
  if (typeof raw === 'string' && VALID_PING_SIGNALS.has(raw as PingSignalType)) {
    return raw as PingSignalType;
  }
  return 'here';
}

export function getPingSignalLabel(signal: PingSignalType | unknown): string {
  const valid = parsePingSignal(signal);
  switch (valid) {
    case 'here':
      return i18n.t('ping.signals.here', 'Here!');
    case 'look':
      return i18n.t('ping.signals.look', 'Look');
    case 'question':
      return i18n.t('ping.signals.question', 'Question?');
    case 'done':
      return i18n.t('ping.signals.done', 'Done');
    case 'help':
      return i18n.t('ping.signals.help', 'Help');
  }
}

export const PingSignalIcon: React.FC<{
  signal: PingSignalType;
  className?: string;
}> = ({ signal, className = 'w-4 h-4' }) => {
  switch (signal) {
    case 'here':
      return React.createElement(MapPin, { className });
    case 'look':
      return React.createElement(Eye, { className });
    case 'question':
      return React.createElement(HelpCircle, { className });
    case 'done':
      return React.createElement(CheckCircle, { className });
    case 'help':
      return React.createElement(LifeBuoy, { className });
  }
};
