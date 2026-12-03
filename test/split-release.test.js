import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import initSqlJs from 'sql.js/dist/sql-asm.js';
test('profile export copies registrations and drops legacy bookkeeping tables without changing the source',async()=>{
 const SQL=await initSqlJs(),source=new SQL.Database();
 source.run("CREATE TABLE registrations(user INTEGER PRIMARY KEY,name TEXT,status TEXT);INSERT INTO registrations VALUES(42,'Test','approved');CREATE TABLE registration_starts(user INTEGER PRIMARY KEY);INSERT INTO registration_starts VALUES(42);CREATE TABLE legacy_receipts(id INTEGER);INSERT INTO legacy_receipts VALUES(8);");
 const original=Buffer.from(source.export());
 const context=vm.createContext({TEST_SQL:SQL,Utilities:{base64Decode:s=>Array.from(Buffer.from(s,'base64')),base64Encode:bytes=>Buffer.from(bytes.map(x=>x&255)).toString('base64')}});
 vm.runInContext(readFileSync(new URL('../google/split-release.gs',import.meta.url),'utf8'),context);
 const result=context.splitRegistrationSnapshot_(original.toString('base64'),'function loadGoogleSqlite(){return TEST_SQL;}');
 const copy=new SQL.Database(Buffer.from(result,'base64'));
 assert.deepEqual(copy.exec('SELECT * FROM registrations')[0].values,[[42,'Test','approved']]);
 assert.deepEqual(copy.exec("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")[0].values,[['registration_starts'],['registrations']]);
 assert.deepEqual(Buffer.from(source.export()),original);source.close();copy.close();
});
