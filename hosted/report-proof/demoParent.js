// The demo family reuses its existing development approval. This process captures the mail for
// that synthetic account so running the proof never sends a login email to the project owner.
import assert from 'node:assert/strict';
import { existsSync, openSync, closeSync, lstatSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import sinon from 'sinon';

const DEMO_PARENT_ID = 'de000000-0000-0000-0000-000000000003';

export async function connectDemoParent(live, timeZone) {
  const { api, connectSite } = live;
  const { email } = await connectSite.account(DEMO_PARENT_ID);
  const earlier = await connectSite.liveApproval(DEMO_PARENT_ID);
  assert.ok(email && earlier?.connectionId, 'The development demo parent must already be connected');

  const browser = new connectSite.Browser(api.server);
  await browser.open(connectSite.HOSTED);
  const EmailService = api.apiRequire('./services/emailService');
  const mail = sinon.stub(EmailService.prototype, 'sendOtpVerification').resolves();
  let code;
  try {
    assert.equal((await browser.sendCode(email)).status, 200, 'The demo sign-in must accept the code request');
    assert.equal(mail.callCount, 1, 'Only the demo login should send a code');
    assert.ok(mail.firstCall.args[0] === email, 'The login code must be for the demo parent');
    code = mail.firstCall.args[1];
  } finally {
    mail.restore();
  }

  const approval = await browser.typeCode(code);
  assert.equal(approval.status, 200, 'The demo sign-in must show approval');
  assert.match(browser.html, /name="keepEarlier"/, 'The approval must offer to keep the earlier connection');
  const atApproval = await connectSite.liveApproval(DEMO_PARENT_ID);
  assert.ok(atApproval?.connectionId === earlier.connectionId, 'The earlier connection changed while signing in');
  assert.ok(atApproval?.permissionVersion === earlier.permissionVersion, 'The earlier permission changed while signing in');
  const allowed = await browser.allow({ keepEarlier: true, allowChanges: earlier.allowChanges, timeZone });
  const tokens = await connectSite.redeem(api.server, browser, allowed.code);
  assert.equal(tokens.status, 200, 'The kept demo connection must redeem');
  const kept = await connectSite.liveApproval(DEMO_PARENT_ID);
  assert.ok(kept?.connectionId === earlier.connectionId, 'The earlier connection must remain in place');
  assert.ok(kept?.permissionVersion === earlier.permissionVersion, 'The earlier permission must remain in place');
  return tokens.body;
}

/** Reuse only this proof's connection after an interrupted run. The caller makes a private run folder. */
export function lockDemoSession(file) {
  const requested = resolve(file);
  const runs = realpathSync(fileURLToPath(new URL('./runs', import.meta.url)));
  const directory = realpathSync(dirname(requested));
  const path = join(directory, basename(requested));
  const directoryInfo = statSync(directory);
  assert.ok(directory.startsWith(runs + sep) && directoryInfo.uid === process.getuid() && !(directoryInfo.mode & 0o077),
    'Put REPORT_DEMO_STATE in a private directory made with mktemp -d under hosted/report-proof/runs');

  const lock = `${path}.lock`;
  const descriptor = openSync(lock, 'wx', 0o600);
  try {
    writeFileSync(descriptor, String(process.pid));
  } finally {
    closeSync(descriptor);
  }

  return {
    async connect(live, timeZone) {
      if (!existsSync(path)) return this.save(await connectDemoParent(live, timeZone));
      const info = lstatSync(path);
      assert.ok(info.isFile() && info.uid === process.getuid() && !(info.mode & 0o077), 'The demo proof session must be private');
      const { body, status } = await live.connectSite.refresh(live.api.server, readFileSync(path, 'utf8'));
      assert.equal(status, 200, 'The saved demo proof connection could not be renewed');
      return this.save(body);
    },
    save(tokens) {
      assert.ok(tokens.refresh_token, 'The demo proof connection has no refresh credential');
      const temporary = `${path}.${process.pid}`;
      writeFileSync(temporary, tokens.refresh_token, { flag: 'wx', mode: 0o600 });
      renameSync(temporary, path);
      return tokens;
    },
    close() { unlinkSync(lock); }
  };
}
