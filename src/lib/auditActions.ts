/**
 * 감사 로그에 기록할 동작 목록 (순수 모듈 — 화면·서버 양쪽에서 쓴다).
 *
 * 여기 없는 문자열이 들어오면 조회 화면에서 코드가 그대로 보이므로,
 * 새 동작을 계측할 때는 반드시 이 표에 라벨을 추가한다.
 */

export const AUDIT_ACTIONS = {
  // 회원
  MEMBER_APPROVE: "회원 승인",
  MEMBER_REJECT: "회원 반려",
  MEMBER_PENDING: "회원 대기 전환",
  MEMBER_TEMP_PASSWORD: "임시 비밀번호 발급",
  MEMBER_GRADE: "회원 등급 변경",
  MEMBER_DISCOUNT: "회원 할인율 변경",
  POINT_ADJUST: "포인트 수동 지급/차감",

  // 주문
  ORDER_STATUS: "주문 상태 변경",
  ORDER_DEPOSIT_CONFIRM: "무통장 입금 확인",
  ORDER_SHIPPING: "송장 등록/수정",
  ORDER_SHIPPING_CLEAR: "송장 삭제",
  ORDER_CANCEL_ADMIN: "주문 취소 (관리자)",
  ORDER_CANCEL_MEMBER: "주문 취소 (회원)",
  ORDER_REFUND_FAILED: "환불 실패",
  PAYMENT_UNCERTAIN: "카드 승인 결과 불명 (수동 확인 필요)",
  PAYMENT_STRAY_REFUNDED: "닫힌 주문 승인 자동 환불",
  PAYMENT_PARTIAL_CANCEL: "나이스페이 부분 취소 수신 (수동 확인 필요)",
  PAYMENT_PENDING_SWEPT: "미결제 카드 주문 자동 정리",
  PAYMENT_UNCERTAIN_RESOLVED: "승인 불명 결제 정리 (관리자 거래조회)",

  // 상품·카탈로그
  PRODUCT_CREATE: "상품 등록",
  PRODUCT_UPDATE: "상품 수정",
  PRODUCT_CATEGORY_ONLY: "상품 카테고리만 변경",
  PRODUCT_NAME_ONLY: "상품명만 수정",
  PRODUCT_DELETE: "상품 삭제",
  PRODUCT_STATUS: "상품 판매/숨김 전환",
  PRODUCT_BULK_PUBLISH: "상품 일괄 판매 전환",
  PRODUCT_BULK_HIDE: "상품 일괄 숨김 전환",
  PRODUCT_SAME_NAME_REVIEW_IMPORT: "동일명 검토 목록 등록",
  PRODUCT_SUPPLIER_AVAILABILITY: "도매처 품절 확인 표시 변경",
  PRODUCT_LOVEMALL_VERIFICATION: "러브몰 판매 전 검수 확인",
  PRODUCT_IMPORT: "1688 상품 수집",
  IMPORT_JOB_DELETE: "수집 기록 삭제",
  ASSET_ADD: "상품 이미지 추가",
  ASSET_DELETE: "상품 이미지 삭제",
  ASSET_KIND: "이미지 자리 변경",
  ASSET_TRANSLATE: "이미지 번역",
  CATEGORY_CREATE: "카테고리 추가",
  CATEGORY_DELETE: "카테고리 삭제",

  // 설정·시스템
  SETTING_SHIPPING: "배송비 정책 변경",
  SETTING_BANK: "입금 계좌 변경",
  SETTING_GRADES: "회원 등급·적립률·할인율 변경",
  SETTING_POINTS: "포인트 정책 변경",
  NAV_UPDATE: "상단 메뉴 변경",
  BRANDING_UPDATE: "로고 변경",
  HOME_UPDATE: "메인 상품 탭 변경",
  COMPANY_UPDATE: "사업자·고객센터 정보 변경",
  ADMIN_PASSWORD: "관리자 비밀번호 변경",

  // 인증
  LOGIN_BLOCKED: "로그인 차단 (시도 초과)",
} as const;

export type AuditAction = keyof typeof AUDIT_ACTIONS;

export const auditLabel = (action: string): string =>
  (AUDIT_ACTIONS as Record<string, string>)[action] ?? action;

/** 조회 화면 필터용 묶음 */
export const AUDIT_GROUPS: { key: string; label: string; actions: AuditAction[] }[] = [
  {
    key: "member",
    label: "회원",
    actions: ["MEMBER_APPROVE", "MEMBER_REJECT", "MEMBER_PENDING", "MEMBER_TEMP_PASSWORD", "MEMBER_GRADE", "MEMBER_DISCOUNT", "POINT_ADJUST"],
  },
  {
    key: "order",
    label: "주문",
    actions: [
      "ORDER_STATUS", "ORDER_DEPOSIT_CONFIRM", "ORDER_SHIPPING", "ORDER_SHIPPING_CLEAR",
      "ORDER_CANCEL_ADMIN", "ORDER_CANCEL_MEMBER", "ORDER_REFUND_FAILED",
      "PAYMENT_UNCERTAIN", "PAYMENT_STRAY_REFUNDED", "PAYMENT_PARTIAL_CANCEL", "PAYMENT_PENDING_SWEPT", "PAYMENT_UNCERTAIN_RESOLVED",
    ],
  },
  {
    key: "product",
    label: "상품",
    actions: [
      "PRODUCT_CREATE", "PRODUCT_UPDATE", "PRODUCT_CATEGORY_ONLY", "PRODUCT_NAME_ONLY", "PRODUCT_DELETE",
      "PRODUCT_STATUS", "PRODUCT_BULK_PUBLISH", "PRODUCT_BULK_HIDE", "PRODUCT_SAME_NAME_REVIEW_IMPORT", "PRODUCT_SUPPLIER_AVAILABILITY", "PRODUCT_LOVEMALL_VERIFICATION", "PRODUCT_IMPORT", "IMPORT_JOB_DELETE", "ASSET_ADD", "ASSET_DELETE",
      "ASSET_KIND", "ASSET_TRANSLATE", "CATEGORY_CREATE", "CATEGORY_DELETE",
    ],
  },
  {
    key: "system",
    label: "설정·인증",
    actions: [
      "SETTING_SHIPPING", "SETTING_BANK", "SETTING_GRADES", "SETTING_POINTS", "NAV_UPDATE", "BRANDING_UPDATE", "HOME_UPDATE",
      "COMPANY_UPDATE", "ADMIN_PASSWORD", "LOGIN_BLOCKED",
    ],
  },
];

/** 돈·권한이 걸려 눈에 띄게 표시할 동작 */
const CRITICAL: AuditAction[] = [
  "ORDER_CANCEL_ADMIN", "ORDER_REFUND_FAILED", "MEMBER_TEMP_PASSWORD",
  "ADMIN_PASSWORD", "PRODUCT_DELETE",
  // 입금 계좌 바꿔치기는 곧바로 돈이 새는 사고다 — 눈에 띄게
  "SETTING_BANK",
  // 할인율은 다음 주문부터 곧바로 청구액이 달라진다 — 누가 언제 바꿨는지 눈에 띄어야 한다
  "MEMBER_DISCOUNT", "SETTING_GRADES",
  // 입금 확인은 "돈을 받았다"고 선언하고 발송을 여는 동작이다 — 누가 눌렀는지 남아야 한다
  "ORDER_DEPOSIT_CONFIRM",
  // 승인 결과를 모르는 상태 — 돈이 나갔을 수 있는데 주문이 안 잡혀 있다. 사람이 봐야 한다
  "PAYMENT_UNCERTAIN", "PAYMENT_STRAY_REFUNDED",
  // 부분 취소는 자동으로 아무것도 안 바꾼다 — 사람이 금액·재고를 맞춰야 한다
  "PAYMENT_PARTIAL_CANCEL",
  // 불명 결제를 확정하거나 닫는 결정 — 돈과 재고가 이 한 번에 갈린다
  "PAYMENT_UNCERTAIN_RESOLVED",
];

export const isCritical = (action: string): boolean =>
  (CRITICAL as string[]).includes(action);

/** 그룹 key → 해당 action 코드 목록 (없는 key 면 빈 배열) */
export function actionsForGroup(key: string): string[] {
  return AUDIT_GROUPS.find((g) => g.key === key)?.actions.slice() ?? [];
}
