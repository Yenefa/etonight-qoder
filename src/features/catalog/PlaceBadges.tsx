import type { CampusConfig, Restaurant, VendorKind } from "../../types";
import { distanceLabel } from "../places/distance";
import { formatHoursWindow, openState } from "../places/hours";

const KIND_LABEL: Record<VendorKind, string> = {
  shop: "门店",
  stall: "校门摊位",
  canteen: "食堂档口",
};

export function VendorBadge({ kind = "shop" }: { kind?: VendorKind }) {
  return (
    <span className={`kind-badge kind-${kind}`}>{KIND_LABEL[kind]}</span>
  );
}

export function OpenBadge({ restaurant }: { restaurant: Restaurant }) {
  if (restaurant.demo && !restaurant.hours?.length) return null;
  const status = openState(new Date(), restaurant.hours ?? []);
  return (
    <span
      className={`open-badge ${status.state}`}
      title={status.detail}
    >
      <i aria-hidden="true" />
      {status.label}
    </span>
  );
}

export function DistanceText({
  restaurant,
  campus,
}: {
  restaurant: Restaurant;
  campus: CampusConfig;
}) {
  const label = distanceLabel(restaurant, campus);
  if (!label) return null;
  return <span className="distance-text">{label}</span>;
}

export function PriceText({ restaurant }: { restaurant: Restaurant }) {
  if (!(restaurant.price > 0)) {
    return <span className="price-text">价格待核实</span>;
  }
  const max = restaurant.priceMax;
  return (
    <span className="price-text">
      ¥{restaurant.price}
      {max != null && max > restaurant.price ? `–${max}` : ""}
      <small>/人</small>
    </span>
  );
}

export function VerifiedLine({ restaurant }: { restaurant: Restaurant }) {
  const { verification } = restaurant;
  if (restaurant.demo || verification.status === "demo") return null;
  if (verification.status === "verified") {
    return (
      <span className="verified-line">
        {verification.verifiedAt} 核实
        {verification.method === "site_visit" ? " · 实地走访" : ""}
      </span>
    );
  }
  return <span className="verified-line pending">信息待核实</span>;
}

export function PhotoCreditLine({ restaurant }: { restaurant: Restaurant }) {
  const source = restaurant.imageSource;
  if (!restaurant.demo) {
    const credit = source.provider || "店内实拍";
    return (
      <p className="photo-credit" title={source.license ?? undefined}>
        {credit}
        {source.takenAt ? ` · ${source.takenAt}` : ""}
        {source.note ? ` · ${source.note}` : ""}
      </p>
    );
  }
  return (
    <p className="photo-credit">
      {source.provider} 菜品配图 · {source.note}
    </p>
  );
}

export function HoursList({ restaurant }: { restaurant: Restaurant }) {
  const windows = restaurant.hours ?? [];
  if (!windows.length) {
    return <p className="hours-empty">营业时间待核实</p>;
  }
  return (
    <ul className="hours-list">
      {windows.map((window) => (
        <li key={`${window.days.join("-")}-${window.open}-${window.close}`}>
          {formatHoursWindow(window)}
        </li>
      ))}
      {restaurant.hoursNote && (
        <li className="hours-note">{restaurant.hoursNote}</li>
      )}
    </ul>
  );
}
