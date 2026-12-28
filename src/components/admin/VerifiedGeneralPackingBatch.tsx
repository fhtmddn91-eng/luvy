"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { previewVerifiedGeneralPacking, applyVerifiedGeneralPacking } from "@/lib/actions/admin-verified-general-packing";
import { btnPrimary } from "@/components/ui/Panel";

type Preview = Exclude<Awaited<ReturnType<typeof previewVerifiedGeneralPacking>>, { error: string }>;

function parse(input: string) {
  return input.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const [id, sourceNo, ...rest] = line.split(/[\t, ]+/);
    return { id, sourceNo, ...(rest.length ? { invalid: true } : {}) };
  });
}

export function VerifiedGeneralPackingBatch() {
  const router = useRouter();
  const [text, setText] = useState("");
  const [pending, start] = useTransition();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState("");
  const [backup, setBackup] = useState(false);
  const inputs = parse(text);

  const load = () => {
    setPreview(null); setMessage(""); setBackup(false);
    start(async () => {
      try {
        const result = await previewVerifiedGeneralPacking(inputs);
        if (result.rows) setPreview(result);
        else setMessage(result.error ?? "조회 실패");
      } catch { setMessage("조회 실패"); }
    });
  };
  const download = () => {
    if (!preview) return;
    const data = JSON.stringify({ rule: "VERIFIED_GENERAL_PACKING_ONLY_V1", input: inputs, original: preview.rows, token: preview.token }, null, 2);
    const url = URL.createObjectURL(new Blob([data], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = "LUVY_일반포장_변경전_백업.json"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000); setBackup(true);
  };
  const save = () => {
    if (!preview || !backup || !preview.count) return;
    const token = preview.token;
    start(async () => {
      try {
        const result = await applyVerifiedGeneralPacking(inputs, token);
        setPreview(null); setBackup(false);
        if ("saved" in result) {
          setMessage(`숨김 ${result.saved}개 · 일반포장 ${result.options}개 추가 완료 · 이미 동일 ${result.unchanged}개 · 보류 ${result.held}개`);
          router.refresh();
        } else setMessage(result.error ?? "실패");
      } catch {
        setMessage("응답 미확인, 다시 조회해주세요."); setPreview(null); setBackup(false);
      }
    });
  };

  return (
    <details className="border border-hairline bg-white" data-testid="verified-general-packing-collapsible">
      <summary className="cursor-pointer px-5 py-4 text-sm font-bold">도매처 검증 일반포장만 일괄 추가</summary>
      <div className="border-t border-hairline p-5">
        <p className="mb-2 text-sm">
          도매처에서 일반포장이 주문 가능하고 추가금 0원으로 확인된 상품 ID·원본번호만 입력합니다.
          무옵션 상품은 제외하고, 판매중·판매예약·중복·다른 옵션이 있는 상품은 보류합니다.
          일반포장 1개(0원 단가, 자체재고 0, 재고추적 없음)만 추가하며 기존 도매가·품번·분류·이미지·설명·판매상태는 변경하지 않습니다.
        </p>
        <label htmlFor="verified-general-packing-input" className="text-xs">검증 상품 ID, 도매처 상품번호 (행당 1개, 최대 80)</label>
        <textarea
          id="verified-general-packing-input" rows={5} className="w-full border p-2 text-xs"
          value={text}
          onChange={e => { setText(e.target.value); setPreview(null); setBackup(false); setMessage(""); }}
          disabled={pending} placeholder="qa-product,123456"
        />
        <button type="button" className={btnPrimary} disabled={pending || !text.trim()} onClick={load}>일반포장 미리보기</button>
        {preview && (
          <div className="mt-4">
            <p role="status">입력 {preview.rows.length}개 · 일반포장 추가 {preview.count}개 · 이미 동일 {preview.unchanged}개 · 보류 {preview.held}개</p>
            <button type="button" className={btnPrimary + " mt-2"} disabled={pending} onClick={download}>변경 전 옵션 JSON 백업</button>
            <div className="max-h-72 overflow-auto">
              <table className="w-full text-xs">
                <thead><tr><th>상품</th><th>품번</th><th>원본번호</th><th>상태</th><th>결과</th></tr></thead>
                <tbody>
                  {preview.rows.map(r => (
                    <tr key={r.id} data-general-packing-preview={r.id}><td>{r.name || r.id}</td><td>{r.sku}</td><td>{r.sourceNo}</td><td>{r.status}</td><td>{r.state}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button type="button" className={btnPrimary + " mt-2"} disabled={pending || !backup || !preview.count} onClick={save}>
              {preview.count}개 일반포장만 추가 확정
            </button>
          </div>
        )}
        {message && <p role="status" className="mt-3 text-sm">{message}</p>}
      </div>
    </details>
  );
}
