"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { previewSupplierAvailability, applySupplierAvailability } from "@/lib/actions/admin-supplier-availability";
import { btnPrimary } from "@/components/ui/Panel";

type Preview = Exclude<Awaited<ReturnType<typeof previewSupplierAvailability>>, { error: string }>;
type State = "SOLD_OUT" | "CLEAR";
const parse = (input: string) => input.split(/\r?\n/).map(s => s.trim()).filter(Boolean).map(line => {
  const [id, sourceNo, ...rest] = line.split(/[\t, ]+/);
  return { id, sourceNo, ...(rest.length ? { invalid: true } : {}) };
});
const asIso = (local: string): string => {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local)) return "";
  const d = new Date(local + ":00+09:00");
  return Number.isFinite(d.getTime()) ? d.toISOString() : "";
};

export function SupplierAvailabilityBatch() {
  const router = useRouter();
  const [text, setText] = useState("");
  const [state, setState] = useState<State>("SOLD_OUT");
  const [checked, setChecked] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const [backup, setBackup] = useState(false);
  const inputs = parse(text), checkedAt = asIso(checked);
  const reset = () => { setPreview(null); setMessage(""); setBackup(false); };
  const load = () => {
    reset();
    start(async () => {
      try {
        const result = await previewSupplierAvailability(inputs, state, checkedAt);
        if (result.rows) setPreview(result); else setMessage(result.error ?? "조회 실패");
      } catch { setMessage("조회 실패"); }
    });
  };
  const download = () => {
    if (!preview) return;
    const data = JSON.stringify({ input: inputs, state, checkedAt, original: preview.rows, token: preview.token }, null, 2);
    const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = "LUVY_도매처품절확인_변경전_백업.json"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000); setBackup(true);
  };
  const save = () => {
    if (!preview || !preview.count || !backup) return;
    const token = preview.token;
    start(async () => {
      try {
        const result = await applySupplierAvailability(inputs, state, checkedAt, token);
        reset();
        if ("saved" in result) {
          setMessage(`확인 기록 ${result.saved}개 저장 · 이미 동일 ${result.unchanged}개 · 보류 ${result.held}개 · 재입고 ${result.restocked?.length ?? 0}개 · 상품 판매·재고 상태 변경 없음`);
          router.refresh();
        } else setMessage(result.error ?? "실패");
      } catch { reset(); setMessage("응답 미확인. 다시 조회해주세요."); }
    });
  };
  return (
    <details className="border border-hairline bg-white" data-testid="supplier-availability-collapsible">
      <summary className="cursor-pointer px-5 py-4 text-sm font-bold">도매처 재고·품절·재입고 확인 관리</summary>
      <div className="border-t border-hairline p-5">
        <p className="mb-2 text-sm">도매처에서 실제 확인한 품절·판매가능 기록만 저장합니다. 기존 품절 확인 상품이 판매가능으로 바뀌면 재입고 이력이 기록되며 다른 검수 사유가 없는 숨김 상품만 재판매 가능 목록에 표시됩니다. 자체재고 0이나 숨김은 품절 근거가 아닙니다. 판매상태·가격·자체재고·고객 화면은 변경하지 않습니다.</p>
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <label htmlFor="supplier-availability-state" className="text-xs">확인 결과</label>
          <select id="supplier-availability-state" value={state} disabled={pending} className="border p-2 text-sm"
            onChange={e => { setState(e.target.value as State); reset(); }}>
            <option value="SOLD_OUT">품절 확인 표시</option>
            <option value="CLEAR">판매가능 확인 (재입고 포함)</option>
          </select>
          <label htmlFor="supplier-availability-checked" className="text-xs">도매처 확인 일시 (한국시간 KST)</label>
          <input id="supplier-availability-checked" type="datetime-local" value={checked} disabled={pending}
            className="border p-2 text-sm" onChange={e => { setChecked(e.target.value); reset(); }} />
        </div>
        <label htmlFor="supplier-availability-input" className="text-xs">검증 상품 ID, 도매처 상품번호 (행당 1개, 최대 80)</label>
        <textarea id="supplier-availability-input" rows={4} className="w-full border p-2 text-xs" value={text} disabled={pending}
          onChange={e => { setText(e.target.value); reset(); }} placeholder="qa-product,123456" />
        <button type="button" className={btnPrimary} disabled={pending || !text.trim() || !checkedAt} onClick={load}>도매처 확인 기록 미리보기</button>
        {preview && <div className="mt-4">
          <p role="status">입력 {preview.rows.length}개 · 기록 갱신 {preview.count}개 · 이미 동일 {preview.unchanged}개 · 보류 {preview.held}개</p>
          <button type="button" className={btnPrimary + " mt-2"} disabled={pending} onClick={download}>변경 전 확인 기록 JSON 백업</button>
          <div className="max-h-72 overflow-auto">
            <table className="w-full text-xs">
              <thead><tr><th>상품</th><th>도매처 번호</th><th>판매상태</th><th>이전 기록</th><th>결과</th></tr></thead>
              <tbody>{preview.rows.map(r => <tr key={r.id} data-availability-preview={r.id}>
                <td>{r.name || r.id}</td><td>{r.sourceNo}</td><td>{r.productStatus}</td>
                <td>{r.before ? (r.before.state === "SOLD_OUT" ? "품절" : r.before.v === 2 ? "재입고" : "판매가능") + " · " + r.before.checkedAt : "없음"}</td><td>{r.result}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <button type="button" className={btnPrimary + " mt-2"} disabled={pending || !backup || !preview.count} onClick={save}>
            {preview.count}개 확인 기록만 저장
          </button>
        </div>}
        {message && <p role="status" className="mt-3 text-sm">{message}</p>}
      </div>
    </details>
  );
}
