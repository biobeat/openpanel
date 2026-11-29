import { expect, test } from 'bun:test';
import { capturingLogger } from '../../test/rpc-fixtures';
import { pickAuditResource, writeAuditLog } from './audit-log';

test('picks only allowlisted id fields, never other input', () => {
  expect(
    pickAuditResource({
      projectId: 'proj_1',
      profileId: 'prof_9',
      password: 'hunter2',
      filters: [{ name: 'email', value: 'patient@example.com' }],
      events: ['screen_view'],
    })
  ).toEqual({ projectId: 'proj_1', profileId: 'prof_9' });
});

test('no ids means no resource', () => {
  expect(pickAuditResource({ range: '7d' })).toBeUndefined();
  expect(pickAuditResource(undefined)).toBeUndefined();
  expect(pickAuditResource('proj_1')).toBeUndefined();
});

test('drops a non-id value smuggled into an id field', () => {
  expect(
    pickAuditResource({ id: 'x'.repeat(500), reportId: { nested: true } })
  ).toBeUndefined();
});

test('writes one info line under `audit` with the message `audit`', () => {
  const logger = capturingLogger();
  writeAuditLog(logger, {
    action: 'trpc.query',
    outcome: 'success',
    userId: 'user_1',
    email: 'carl@openpanel.dev',
    sessionId: 'sess_1',
    ip: '203.0.113.7',
    userAgent: 'ua',
    target: 'chart.chart',
  });
  expect(logger.lines).toHaveLength(1);
  expect(logger.lines[0]).toMatchObject({
    level: 'info',
    message: 'audit',
    payload: { audit: { action: 'trpc.query', userId: 'user_1' } },
  });
});

test('a throwing logger does not break the caller', () => {
  const logger = capturingLogger();
  logger.info = () => {
    throw new Error('disk full');
  };
  expect(() =>
    writeAuditLog(logger, {
      action: 'trpc.query',
      outcome: 'success',
      userId: null,
      email: null,
      sessionId: null,
      ip: null,
      userAgent: null,
      target: 'x',
    })
  ).not.toThrow();
});
