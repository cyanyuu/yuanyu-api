/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import type { LogOtherData } from '../types'

type Translate = (key: string) => string

export function getTaskUsageSummary(
  other: LogOtherData | null,
  formatNumber: (value: number) => string,
  t: Translate
): string | null {
  if (!other?.is_task) return null

  const parts: string[] = []
  const seconds = other.usage_facts?.seconds ?? other.seconds
  const imageCount = other.usage_facts?.image_count ?? other.image_count
  const tokens = other.usage_facts?.tokens

  if (typeof tokens === 'number' && Number.isFinite(tokens) && tokens >= 0) {
    parts.push(`${t('Tokens')}: ${formatNumber(tokens)}`)
  }

  if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0) {
    parts.push(`${formatNumber(seconds)} ${t('second')}`)
  }
  if (
    typeof imageCount === 'number' &&
    Number.isFinite(imageCount) &&
    imageCount >= 0
  ) {
    parts.push(`${t('Image count')}: ${formatNumber(imageCount)}`)
  }

  return parts.length > 0 ? `${t('Usage')}: ${parts.join(' · ')}` : null
}
