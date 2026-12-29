import { expect, test } from 'bun:test'
import { trafficAge } from './traffic-age'

test('traffic age shows completed units and switches at exact thresholds', () => {
  const day = 24 * 60
  expect(trafficAge(-1, 'ru')).toBe('сейчас')
  expect(trafficAge(0, 'ru')).toBe('сейчас')
  expect(trafficAge(1, 'ru')).toBe('1 минуту назад')
  expect(trafficAge(22, 'ru')).toBe('22 минуты назад')
  expect(trafficAge(59, 'ru')).toBe('59 минут назад')
  expect(trafficAge(60, 'ru')).toBe('1 час назад')
  expect(trafficAge(day - 1, 'ru')).toBe('23 часа назад')
  expect(trafficAge(day, 'ru')).toBe('1 день назад')
  expect(trafficAge(30 * day - 1, 'ru')).toBe('29 дней назад')
  expect(trafficAge(30 * day, 'ru')).toBe('1 месяц назад')
  expect(trafficAge(61 * day, 'en')).toBe('2 months ago')
})
