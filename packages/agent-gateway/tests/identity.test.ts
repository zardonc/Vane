import { expect,test } from 'vitest';
import { ReplayDriver,sameExecutionIdentity,type ExecutionIdentity } from '../src/index.js';

const identity:ExecutionIdentity={workspaceId:'w',ownerIncarnation:'o',runId:'r',runEpoch:1,expectedTurnId:'t',requirementRevision:1};
test('incomplete caller identities never match, even when both omit the same field',()=>{
  const {expectedTurnId:_turn,...missing}=identity;void _turn;
  expect(sameExecutionIdentity(missing as ExecutionIdentity,missing as ExecutionIdentity)).toBe(false);
});
test('the public Replay dispatch boundary rejects a missing turn identity',async()=>{
  const driver=new ReplayDriver([]),session=await driver.startSession({taskId:'t',runnerId:'r',cwd:process.cwd()});
  const {expectedTurnId:_turn,...missing}=identity;void _turn;
  try{await expect(driver.startTurn(session,{identity:missing as ExecutionIdentity,prompt:'Check'})).rejects.toThrow('EXECUTION_IDENTITY_REQUIRED');}
  finally{await driver.closeSession(session);}
});
