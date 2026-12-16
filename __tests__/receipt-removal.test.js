import {nextReceiptNumber} from '../src/payments/receiptNumbers';
import {assertNoRemovedSale,nextOtherReceiptCounter} from '../src/payments/receiptRemoval';
import {memoryRealm} from '../test-support/memoryRealm';
import {receiptRemovalRows,planReceiptRemoval,removeReviewedReceipts,planReceiptRestore,restoreReviewedReceipt,assertNoRemovedNotice,markAdviceUploadAttempt} from '../src/payments/receiptRemoval';
import {assertNewOpNotices} from '../src/payments/opReceipts';
import {assertNewPaNotices,savePaReceipt} from '../src/payments/paReceipts';
import {assertNewAdviceNotices} from '../src/advice/duplicates';
const now=new Date('2026-11-10T12:00:00Z');
function setup(){
 const db=memoryRealm(),base={receiptDate:now,city:'BTU',userName:'TEST',pondokId:'P1'};
 const op={opNo:'OPNOTICE',opDate:now,amount:.8,taxAmount:.05,tax:6};
 const pa={id:'PA1:0',receiptNo:'PA1',city:'BTU',noticeKind:'compound',paNo:'PANOTICE',paDate:now,amount:20};
 const an={id:'AN1|0',noticeNo:'ANNOTICE',noticeDate:now,city:'BTU',carNo:'TEST'};
 const coupon={startingCouponNo:'C1',endingCouponNo:'C2',amount:2};
 const mbill={mBillNo:'MB1',amount:1};
 Object.assign(db.tables,{OpReceiptHeader:[{...base,receiptNo:'OP1',items:[op]}],OpReceiptItem:[op],
 PaReceiptHeader:[{...base,receiptNo:'PA1',paType:'C',status:'pending',items:[],lines:[pa]}],PaReceiptLine:[pa],
 AdviceReceiptHeader:[{...base,receiptNo:'AN1',status:'pending',overdue:false,items:[an],postingPayload:JSON.stringify({receiptNo:'AN1'})}],AdviceReceiptItem:[an],
 CouponReceiptHeader:[{...base,receiptNo:'C1',items:[coupon]}],CouponReceiptItem:[coupon],
 MBillReceiptHeader:[{...base,receiptNo:'M1',items:[mbill]}],MBillReceiptItem:[mbill]});
 // Faithful primary keys for the added tables and all receipt detail tables.
 const idFor={ReceiptRemovalArchive:'id',ReceiptUploadAttempt:'id',PaReceiptLine:'id',AdviceReceiptItem:'id',OpReceiptItem:'opNo',PaReceiptItem:'paNo',CouponReceiptItem:'startingCouponNo',MBillReceiptItem:'mBillNo'};
 db.objectForPrimaryKey=function(name,k){const pk=idFor[name]||'receiptNo';return this.objects(name).find(x=>x[pk]===k);};
 db.create=function(name,value,update){const pk=idFor[name]||'receiptNo',existing=this.objectForPrimaryKey(name,value[pk]);if(existing){if(!update)throw Error('Duplicate');Object.assign(existing,value);return existing;}const row={...value};this.objects(name);this.tables[name].push(row);return row;};
 return db;
}
function remove(db,group='all'){const plan=planReceiptRemoval(db,receiptRemovalRows(db,group));removeReviewedReceipts(db,plan,'ADMIN');return plan;}
test('all types removed atomically with exact recoverable snapshots, counters unchanged, no server calls',()=>{
 const db=setup(),counters=JSON.stringify(db.tables.GeneralProfile),plan=remove(db);
 expect(plan.receipts).toHaveLength(5);expect(db.objects('ReceiptRemovalArchive')).toHaveLength(5);
 for(const name of ['OpReceiptHeader','OpReceiptItem','PaReceiptHeader','PaReceiptLine','AdviceReceiptHeader','AdviceReceiptItem','CouponReceiptHeader','CouponReceiptItem','MBillReceiptHeader','MBillReceiptItem'])expect(db.objects(name)).toHaveLength(0);
 expect(JSON.stringify(db.tables.GeneralProfile)).toBe(counters);
 for(const a of [...db.objects('ReceiptRemovalArchive')])restoreReviewedReceipt(db,planReceiptRestore(db,a.id));
 expect(db.objects('ReceiptRemovalArchive')).toHaveLength(0);expect(db.objects('OpReceiptHeader')[0].receiptDate).toEqual(now);expect(db.objects('OpReceiptHeader')[0].items[0].opDate).toEqual(now);
 expect(db.objects('PaReceiptHeader')[0].lines[0]).toBe(db.objects('PaReceiptLine')[0]);expect(db.objects('AdviceReceiptHeader')[0].items[0]).toBe(db.objects('AdviceReceiptItem')[0]);
});
test('OP group includes current AN; PA group includes overdue AN and PA, without deleting other group',()=>{
 const db=setup();expect(receiptRemovalRows(db,'op').map(x=>x.kind)).toEqual(['an','op']);
 db.tables.AdviceReceiptHeader[0].overdue=true;expect(receiptRemovalRows(db,'pa').map(x=>x.kind)).toEqual(['an','pa']);remove(db,'pa');expect(db.objects('OpReceiptHeader')).toHaveLength(1);
});
test.each(['uncertain','uploading','legacy-review','unknown'])('PA %s blocked without changes',status=>{const db=setup();db.tables.PaReceiptHeader[0].status=status;expect(()=>remove(db)).toThrow(/unknown outcome/);expect(db.objects('ReceiptRemovalArchive')).toHaveLength(0);});
const uploadedPaRemovalMessage='This PA receipt is marked uploaded (it may already be in Office). It cannot be removed here. Ask Office to reconcile it first.';
test('manual PA removal refuses a receipt marked uploaded at review and at removal',()=>{
 const db=setup(),selection=[{kind:'pa',receiptNo:'PA1'}];
 const plan=planReceiptRemoval(db,selection);
 db.tables.PaReceiptHeader[0].status='uploaded';
 const before=JSON.stringify(db.tables);
 expect(()=>planReceiptRemoval(db,selection)).toThrow(uploadedPaRemovalMessage);
 expect(()=>removeReviewedReceipts(db,plan,'ADMIN')).toThrow(uploadedPaRemovalMessage);
 expect(JSON.stringify(db.tables)).toBe(before);
});
test.each(['all','pa'])('manual %s group removal refuses the whole batch when a PA is marked uploaded',group=>{
 const db=setup();
 db.tables.AdviceReceiptHeader[0].overdue=true;
 const selection=receiptRemovalRows(db,group),plan=planReceiptRemoval(db,selection);
 db.tables.PaReceiptHeader[0].status='uploaded';
 const before=JSON.stringify(db.tables);
 expect(()=>planReceiptRemoval(db,selection)).toThrow(uploadedPaRemovalMessage);
 expect(()=>removeReviewedReceipts(db,plan,'ADMIN')).toThrow(uploadedPaRemovalMessage);
 expect(JSON.stringify(db.tables)).toBe(before);
});
test('unresolved outbox, even malformed, blocks both removal and restore',()=>{const db=setup();remove(db,'op');const a=db.objects('ReceiptRemovalArchive')[0];db.tables.LegacyPostingOutbox=[{id:'pending',payload:'broken'}];expect(()=>remove(db,'pa')).toThrow(/unresolved/);expect(()=>planReceiptRestore(db,a.id)).toThrow(/unresolved/);});
test('durable AN attempt blocks removal even after cold restart or timeout',()=>{const db=setup();markAdviceUploadAttempt(db,[{receiptNo:'AN1'}]);expect(()=>remove(db,'op')).toThrow(/may already/);expect(db.objects('AdviceReceiptHeader')).toHaveLength(1);});
test('changed record after confirmation rejects entire batch',()=>{const db=setup(),plan=planReceiptRemoval(db,receiptRemovalRows(db,'all'));db.tables.OpReceiptItem[0].amount=9;expect(()=>removeReviewedReceipts(db,plan,'ADMIN')).toThrow(/changed/);expect(db.objects('ReceiptRemovalArchive')).toHaveLength(0);expect(db.objects('PaReceiptHeader')).toHaveLength(1);});
test('new upload begun during confirmation blocks deletion',()=>{const db=setup(),plan=planReceiptRemoval(db,receiptRemovalRows(db,'all'));markAdviceUploadAttempt(db,[{receiptNo:'AN1'}]);expect(()=>removeReviewedReceipts(db,plan,'ADMIN')).toThrow(/may already/);});
test('shared details rejected, orphan legacy records never swept away',()=>{const db=setup();db.tables.OpReceiptItem.push({opNo:'ORPHAN'});remove(db,'op');expect(db.objects('OpReceiptItem')).toEqual([{opNo:'ORPHAN'}]);const other=setup();other.tables.OpReceiptHeader.push({...other.tables.OpReceiptHeader[0],receiptNo:'OTHER'});expect(()=>remove(other,'op')).toThrow(/shared/);});
test('unlinked scoped PA/AN detail blocks removal',()=>{const db=setup();db.tables.PaReceiptLine.push({id:'PA1:1',receiptNo:'PA1'});expect(()=>remove(db,'pa')).toThrow(/unlinked/);});
test('archive write failure rolls entire deletion back',()=>{const db=setup(),before=JSON.stringify(db.tables),original=db.create.bind(db);db.create=(name,value,...args)=>{if(name==='ReceiptRemovalArchive'&&value.kind==='op')throw Error('disk');return original(name,value,...args);};expect(()=>remove(db)).toThrow('disk');expect(JSON.stringify(db.tables).includes('OPNOTICE')).toBe(true);expect(db.objects('ReceiptRemovalArchive')).toHaveLength(0);expect(db.objects('PaReceiptHeader')).toHaveLength(1);});
test('manually removed OP and AN notices can be collected again',()=>{
 const db=setup();remove(db);
 expect(()=>assertNewOpNotices(db,'BTU',[{opNo:'OPNOTICE'}])).not.toThrow();
 expect(()=>assertNewAdviceNotices(db,[{city:'BTU',noticeNo:'ANNOTICE'}])).not.toThrow();
});
test.each(['C','O'])('manually removed PA notices can be saved again as type %s',paType=>{
 const db=setup(), original=db.tables.PaReceiptHeader[0];
 original.paType=paType;
 remove(db,'pa');
 const receiptNo='PA-P1-72';
 db.write(()=>savePaReceipt(db,{receiptNo,city:'BTU',paType},[{paNo:'PANOTICE',paDate:now}]));
 expect(db.objectForPrimaryKey('PaReceiptHeader',receiptNo).lines[0].paNo).toBe('PANOTICE');
 expect(()=>planReceiptRestore(db,JSON.stringify(['pa','PA1']))).toThrow(/Notice PANOTICE was collected again on receipt PA-P1-72/);
});
test.each([
 ['op','OpReceiptHeader','items',{opNo:' opnotice '}],
 ['an','AdviceReceiptHeader','items',{id:'NEW|0',noticeNo:' annotice '}],
 ['coupon','CouponReceiptHeader','items',{startingCouponNo:'C2',endingCouponNo:'C9'}],
 ['mbill','MBillReceiptHeader','items',{mBillNo:' mb1 '}],
])('restore rechecks active %s details written after review', (kind,table,list,item)=>{
 const db=setup();remove(db);
 const archive=db.objects('ReceiptRemovalArchive').find(row=>row.kind===kind);
 const plan=planReceiptRestore(db,archive.id);
 db.tables[table].push({receiptNo:'NEW',city:' btu ',[list]:[item]});
 expect(()=>restoreReviewedReceipt(db,plan)).toThrow(/collected again on receipt NEW/);
 expect(db.objectForPrimaryKey('ReceiptRemovalArchive',archive.id)).toBeDefined();
 expect(db.objects(table).map(row=>row.receiptNo)).toEqual(['NEW']);
});
test.each([
 ['coupon','CouponReceiptItem',{startingCouponNo:'C2',endingCouponNo:'C9'}],
 ['mbill','MBillReceiptItem',{mBillNo:' mb1 ',city:'BTU'}],
])('restore blocks re-collected %s items even without a linked receipt',(kind,table,item)=>{
 const db=setup();remove(db);
 db.tables[table].push(item);
 expect(()=>planReceiptRestore(db,db.objects('ReceiptRemovalArchive').find(row=>row.kind===kind).id))
  .toThrow(/collected again in local receipt details/);
});
test.each([
 ['BTU',true],['',true],['OTHER',false],
])('legacy PA restore checks cross-family detail with city "%s"',(city,blocked)=>{
 const db=setup(), pa=db.tables.PaReceiptHeader[0];
 pa.items=[{paNo:'NOTICE'}];pa.lines=[];
 db.tables.PaReceiptItem=pa.items;db.tables.PaReceiptLine=[];
 remove(db,'pa');
 db.tables.AdviceReceiptItem.push({id:'NEW|0',noticeNo:' notice ',city});
 const plan=()=>planReceiptRestore(db,JSON.stringify(['pa','PA1']));
 if(blocked)expect(plan).toThrow(/collected again/);
 else expect(plan).not.toThrow();
});
test.each(['ADMIN','administrator'])('legacy manual archives from %s never block collection',removedBy=>{
 const db=setup();remove(db);
 db.tables.ReceiptRemovalArchive=[
  {kind:'pa',receiptNo:'LEGACY',removedBy,payload:JSON.stringify({city:'BTU',paType:'C',items:[{paNo:'PANOTICE'}]})},
  {kind:'coupon',receiptNo:'LEGACY-CP',removedBy,payload:'broken'},
  {kind:'op',receiptNo:'LEGACY-OP',removedBy,payload:'broken'},
 ];
 expect(()=>assertNewPaNotices(db,{city:'BTU',paType:'C'},[{paNo:'PANOTICE'}])).not.toThrow();
 expect(()=>assertNewOpNotices(db,'BTU',[{opNo:'OPNOTICE'}])).not.toThrow();
 expect(()=>assertNoRemovedSale(db,'coupon',null,[{startingCouponNo:'C1',endingCouponNo:'C2'}])).not.toThrow();
});
test('confirmed Office archives still block OP, PA, AN and sale collection',()=>{
 const db=setup();
 db.write(()=>{
  for(const [kind,table] of [['op','OpReceiptHeader'],['pa','PaReceiptHeader'],['an','AdviceReceiptHeader'],['coupon','CouponReceiptHeader'],['mbill','MBillReceiptHeader']]){
   archiveConfirmedUpload(db,kind,db.tables[table][0]);
  }
 });
 expect(()=>assertNewOpNotices(db,'BTU',[{opNo:'OPNOTICE'}])).toThrow(/locally removed/);
 expect(()=>assertNewPaNotices(db,{city:'BTU',paType:'C'},[{paNo:'PANOTICE'}])).toThrow(/locally removed/);
 expect(()=>assertNewAdviceNotices(db,[{city:'BTU',noticeNo:'ANNOTICE'}])).toThrow(/locally removed/);
 expect(()=>assertNoRemovedSale(db,'mbill','BTU',[{mBillNo:'MB1'}])).toThrow(/locally removed/);
 expect(()=>assertNoRemovedSale(db,'coupon',null,[{startingCouponNo:'C2',endingCouponNo:'C9'}])).toThrow(/locally removed/);
});
test('unreadable confirmed Office evidence fails closed for notices and sales',()=>{
 const db=setup();db.tables.ReceiptRemovalArchive=[{kind:'coupon',removedBy:'office-upload-confirmed',payload:'broken'}];
 expect(()=>assertNoRemovedNotice(db,'op','BTU','OPNOTICE')).toThrow('Removed receipt evidence cannot be read. Ask Office to review before collecting.');
 expect(()=>assertNoRemovedSale(db,'coupon',null,[{startingCouponNo:'C1',endingCouponNo:'C2'}])).toThrow('Removed receipt evidence is unreadable.');
});
test('restore will not overwrite a newly active or orphan receipt/detail',()=>{const db=setup();remove(db,'op');const a=db.objects('ReceiptRemovalArchive').find(x=>x.kind==='op');db.tables.OpReceiptItem.push({opNo:'OPNOTICE'});expect(()=>planReceiptRestore(db,a.id)).toThrow(/collected again in local receipt details/);expect(db.objects('ReceiptRemovalArchive')).toHaveLength(2);});
test('restore preserves the uploaded status and timestamp of an older manual archive',()=>{
 const db=setup();
 remove(db,'pa');
 const archive=db.tables.ReceiptRemovalArchive[0];
 archive.payload=JSON.stringify({...JSON.parse(archive.payload),status:'uploaded',uploadedAt:now});
 restoreReviewedReceipt(db,planReceiptRestore(db,archive.id));
 expect(db.objects('PaReceiptHeader')[0].status).toBe('uploaded');
 expect(db.objects('PaReceiptHeader')[0].uploadedAt).toEqual(now);
});

test('manual archives retain the number high-water and allow bill and coupon re-collection',()=>{
 const db=setup();db.tables.OpReceiptHeader[0].receiptNo='OP-P1-90';db.tables.CouponReceiptHeader[0].receiptNo='CP-P1-90';db.tables.MBillReceiptHeader[0].receiptNo='MB-P1-90';
 const pa=db.tables.PaReceiptHeader[0];
 pa.receiptNo='PA-P1-90';pa.paType='O';pa.lines[0].receiptNo=pa.receiptNo;
 remove(db);const profile={...db.tables.GeneralProfile[0],CouponReceiptPrefix:'CP',CouponReceiptNo:0,MBillReceiptPrefix:'MB',MBillReceiptNo:0};
 expect(nextReceiptNumber(db,profile,false).next).toBe(91);expect(nextReceiptNumber(db,profile,true).next).toBe(91);expect(nextOtherReceiptCounter(db,profile,'coupon')).toBe(91);expect(nextOtherReceiptCounter(db,profile,'mbill')).toBe(91);
 expect(()=>assertNoRemovedSale(db,'mbill','BTU',[{mBillNo:'MB1'}])).not.toThrow();
 expect(()=>assertNoRemovedSale(db,'coupon',null,[{startingCouponNo:'C2',endingCouponNo:'C9'}])).not.toThrow();
});

// Automatic cleanup never guesses acceptance from pending/unknown records.
import {archiveConfirmedUpload,cleanupPreviouslyUploaded} from '../src/payments/receiptRemoval';
function uploadedFixtures(db) {
 const pa=db.tables.PaReceiptHeader[0],an=db.tables.AdviceReceiptHeader[0];
 pa.status='uploaded';pa.uploadedAt=now;pa.uploadPayload=JSON.stringify({receiptNo:pa.receiptNo});
 an.status='posted';an.postedAt=now;
 return {pa,an};
}
test('confirmed Office upload archives a PA marked uploaded',()=>{
 const db=setup(),{pa}=uploadedFixtures(db);
 db.write(()=>archiveConfirmedUpload(db,'pa',pa));
 expect(db.objects('PaReceiptHeader')).toHaveLength(0);
 expect(db.objects('PaReceiptLine')).toHaveLength(0);
 expect(db.objects('ReceiptRemovalArchive')).toEqual([
  expect.objectContaining({kind:'pa',receiptNo:'PA1',removedBy:'office-upload-confirmed'}),
 ]);
});
test('historical PA stays for reconciliation while acknowledged posted AN leaves active lists',()=>{
 const db=setup();uploadedFixtures(db);const counters=JSON.stringify(db.tables.GeneralProfile);
 expect(cleanupPreviouslyUploaded(db)).toEqual({removed:1,held:1});
 expect(db.objects('PaReceiptHeader')).toHaveLength(1);expect(db.objects('AdviceReceiptHeader')).toHaveLength(0);
 expect(db.objects('OpReceiptHeader')).toHaveLength(1);expect(db.objects('MBillReceiptHeader')).toHaveLength(1);
 expect(db.objects('ReceiptRemovalArchive')).toHaveLength(1);expect(JSON.stringify(db.tables.GeneralProfile)).toBe(counters);
 db.objects('ReceiptRemovalArchive').forEach(a=>expect(()=>planReceiptRestore(db,a.id)).toThrow(/upload queue/));
 expect(cleanupPreviouslyUploaded(db)).toEqual({removed:0,held:1});
});
test.each(['pending','uncertain','uploading','legacy-review'])('automatic sweep retains PA %s without reclassifying or posting',status=>{
 const db=setup();db.tables.PaReceiptHeader[0].status=status;db.objects('LegacyPostingOutbox');const before=JSON.stringify(db.tables);
 expect(cleanupPreviouslyUploaded(db)).toEqual({removed:0,held:0});expect(JSON.stringify(db.tables)).toBe(before);
});
test('historical flags without valid timestamp/payload evidence stay active for review',()=>{
 const db=setup();uploadedFixtures(db);db.tables.PaReceiptHeader[0].uploadPayload='bad';db.tables.AdviceReceiptHeader[0].postedAt=null;
 expect(cleanupPreviouslyUploaded(db)).toEqual({removed:0,held:2});expect(db.objects('ReceiptRemovalArchive')).toHaveLength(0);
});
test('saved unresolved outbox or known AN attempt prevents historical sweep',()=>{
 const db=setup();uploadedFixtures(db);db.tables.LegacyPostingOutbox=[{id:'pending',payload:'bad'}];expect(cleanupPreviouslyUploaded(db)).toEqual({removed:0,held:0});
 db.tables.LegacyPostingOutbox=[];db.tables.ReceiptUploadAttempt=[{id:JSON.stringify(['an','AN1']),receiptNo:'AN1'}];
 expect(cleanupPreviouslyUploaded(db)).toEqual({removed:0,held:2});expect(db.objects('AdviceReceiptHeader')).toHaveLength(1);
});
test.each([false,true])('unknown PA type preserves the Office confirmation rule (%s)',confirmed=>{
 const db=setup(),pa=db.tables.PaReceiptHeader[0];
 pa.paType='UNKNOWN';
 if(confirmed){pa.status='uploaded';db.write(()=>archiveConfirmedUpload(db,'pa',pa));}
 else remove(db,'pa');
 const a=db.objects('ReceiptRemovalArchive').find(x=>x.kind==='pa'),row=JSON.parse(a.payload),notice=row.lines[0].paNo;
 for(const kind of ['compound','op']){
  const check=()=>assertNoRemovedNotice(db,kind,row.city,notice);
  if(confirmed)expect(check).toThrow(/do not collect again/);
  else expect(check).not.toThrow();
 }
});
test('atomic confirmed archive failure retains whole live receipt and no partial history',()=>{
 const db=setup(),before=JSON.stringify(db.tables),del=db.delete.bind(db);db.delete=x=>{del(x);throw Error('disk');};
 expect(()=>db.write(()=>archiveConfirmedUpload(db,'op',db.tables.OpReceiptHeader[0]))).toThrow('disk');
 expect(JSON.stringify(db.tables)).toBe(before);
});

import {paUploadLabel} from '../src/payments/paReceipts';
test('old PA false-success HTTP200 marker with valid timestamp/payload is retained exactly without confirmed archive',()=>{
 const db=setup();uploadedFixtures(db);db.tables.AdviceReceiptHeader[0].status='pending';db.objects('LegacyPostingOutbox');
 const before=JSON.stringify(db.tables);
 expect(cleanupPreviouslyUploaded(db)).toEqual({removed:0,held:1});expect(JSON.stringify(db.tables)).toBe(before);
 expect(db.objects('PaReceiptHeader')[0].status).toBe('uploaded');expect(db.objects('ReceiptRemovalArchive')).toHaveLength(0);
 expect(paUploadLabel(db.objects('PaReceiptHeader')[0])).toBe('Previously marked uploaded - verify with Office');
});
