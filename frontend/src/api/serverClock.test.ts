import { afterEach, describe, expect, it } from 'vitest';
import { forgetServerClock, noteServerDate, serverAhead } from './serverClock';

const answer = (sentAt: number) =>
  new Response(null, { headers: { Date: new Date(sentAt).toUTCString() } });
const NOW = Date.UTC(2030, 0, 2, 21, 5);
const PLANS = '/events?scope=attending&limit=50';

afterEach(forgetServerClock);

describe('the server clock', () => {
  it('knows nothing before an answer with a Date', () => {
    expect(serverAhead()).toBe(-Infinity);
    noteServerDate(new Response(null), '/notifications/unread-count');
    expect(serverAhead()).toBe(-Infinity);
  });

  it('is how far the server’s clock reads ahead of the tab’s own, not the device’s', () => {
    noteServerDate(answer(NOW), '/notifications/unread-count');
    expect(serverAhead()).toBeCloseTo(NOW - performance.now(), -3);
  });

  it('takes the highest of the saveable answers while no other has been seen', () => {
    noteServerDate(answer(NOW - 7 * 86_400_000), '/me');
    noteServerDate(answer(NOW), PLANS);
    noteServerDate(answer(NOW - 86_400_000), PLANS);
    expect(serverAhead()).toBeCloseTo(NOW - performance.now(), -3);
  });

  it('follows the latest live answer, up or down, and ignores saved ones from then on', () => {
    noteServerDate(answer(NOW + 60_000), '/notifications/unread-count');
    // The server's clock was stepped back, or the tab's drifted.
    noteServerDate(answer(NOW), '/notifications/unread-count');
    expect(serverAhead()).toBeCloseTo(NOW - performance.now(), -3);
    noteServerDate(answer(NOW + 3_600_000), '/me');
    noteServerDate(answer(NOW + 3_600_000), PLANS);
    expect(serverAhead()).toBeCloseTo(NOW - performance.now(), -3);
  });
});
