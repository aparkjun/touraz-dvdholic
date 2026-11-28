package com.dvdholic.holic;

import android.app.Activity;
import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;

import com.android.billingclient.api.AcknowledgePurchaseParams;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 일회성 상품 {@code dvdholic_unlock}.
 * Play 스토어 설치본은 Google Play Billing, 원스토어·사이드로드는 원스토어 IAP.
 */
@CapacitorPlugin(name = "AppUnlock")
public class AppUnlockPlugin extends Plugin implements PurchasesUpdatedListener {

    public static final String PRODUCT_ID = "dvdholic_unlock";

    private BillingClient billingClient;
    @Nullable
    private OneStoreUnlockBilling oneStore;
    private final AtomicBoolean connecting = new AtomicBoolean(false);
    private final List<Runnable> onReady = new CopyOnWriteArrayList<>();
    @Nullable
    private PluginCall pendingPurchase;
    private final AtomicBoolean purchaseSettled = new AtomicBoolean(true);
    private final Handler main = new Handler(Looper.getMainLooper());

    @Override
    public void load() {
        if (!BillingStore.useGooglePlay(getContext())) {
            oneStore = new OneStoreUnlockBilling(this);
            oneStore.load();
            return;
        }
        billingClient = BillingClient.newBuilder(getContext())
                .setListener(this)
                .enablePendingPurchases(
                        PendingPurchasesParams.newBuilder().enableOneTimeProducts().build())
                .enableAutoServiceReconnection()
                .build();
        connect(null);
    }

    @Override
    protected void handleOnDestroy() {
        if (oneStore != null) {
            oneStore.destroy();
            oneStore = null;
        }
        if (billingClient != null) {
            try {
                billingClient.endConnection();
            } catch (Exception ignored) {
                /* already closed */
            }
        }
        super.handleOnDestroy();
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        main.postDelayed(() -> {
            PluginCall call = pendingPurchase;
            if (call == null || purchaseSettled.get() || billingClient == null || !billingClient.isReady()) return;
            queryOwned(call, true);
        }, 700);
    }

    @PluginMethod
    public void isUnlocked(PluginCall call) {
        if (oneStore != null) {
            oneStore.isUnlocked(call);
            return;
        }
        runWhenReady(call, () -> queryOwned(call, false), 12000);
    }

    @PluginMethod
    public void restore(PluginCall call) {
        if (oneStore != null) {
            oneStore.restore(call);
            return;
        }
        runWhenReady(call, () -> queryOwned(call, true), 20000);
    }

    @PluginMethod
    public void getProduct(PluginCall call) {
        if (oneStore != null) {
            oneStore.getProduct(call);
            return;
        }
        runWhenReady(call, () -> queryDetails(call, details -> {
            JSObject out = new JSObject();
            out.put("productId", PRODUCT_ID);
            if (details != null) {
                ProductDetails.OneTimePurchaseOfferDetails offer = pickOffer(details);
                if (offer != null) {
                    out.put("price", offer.getFormattedPrice());
                    out.put("priceAmountMicros", offer.getPriceAmountMicros());
                    out.put("currency", offer.getPriceCurrencyCode());
                }
                out.put("title", details.getTitle());
                out.put("description", details.getDescription());
            }
            call.resolve(out);
        }));
    }

    @PluginMethod
    public void purchase(PluginCall call) {
        if (oneStore != null) {
            oneStore.purchase(call);
            return;
        }
        call.setKeepAlive(true);
        runWhenReady(call, () -> queryOwnedThen(call, owned -> {
            if (owned) {
                purchaseSettled.set(false);
                pendingPurchase = call;
                finishPurchase(call, true, false);
                return;
            }
            launchPurchase(call);
        }));
    }

    private void launchPurchase(PluginCall call) {
        queryDetails(call, details -> {
            if (details == null) {
                reject(call, "PRODUCT_UNAVAILABLE", "인앱 상품을 찾을 수 없습니다. Play Console 상품 ID를 확인하세요.");
                return;
            }
            Activity activity = getActivity();
            if (activity == null) {
                reject(call, "NO_ACTIVITY", "결제 화면을 열 수 없습니다.");
                return;
            }
            ProductDetails.OneTimePurchaseOfferDetails offer = pickOffer(details);
            BillingFlowParams.ProductDetailsParams.Builder pd =
                    BillingFlowParams.ProductDetailsParams.newBuilder().setProductDetails(details);
            String offerToken = offerTokenOf(offer);
            if (offerToken != null) {
                pd.setOfferToken(offerToken);
            }
            BillingFlowParams flow = BillingFlowParams.newBuilder()
                    .setProductDetailsParamsList(List.of(pd.build()))
                    .build();
            purchaseSettled.set(false);
            pendingPurchase = call;
            main.post(() -> {
                try {
                    BillingResult launched = billingClient.launchBillingFlow(activity, flow);
                    int code = launched.getResponseCode();
                    if (code == BillingClient.BillingResponseCode.OK) return;
                    if (code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) {
                        queryOwned(call, true);
                        return;
                    }
                    String debug = launched.getDebugMessage();
                    reject(call, "LAUNCH_FAILED", debug == null || debug.isBlank() ? "결제 화면을 열지 못했습니다." : debug);
                } catch (Throwable t) {
                    reject(call, "LAUNCH_FAILED", t.getMessage() == null ? "결제 화면을 열지 못했습니다." : t.getMessage());
                }
            });
        });
    }

    @Override
    public void onPurchasesUpdated(@NonNull BillingResult billingResult, @Nullable List<Purchase> purchases) {
        PluginCall call = pendingPurchase;
        int code = billingResult.getResponseCode();
        if (code == BillingClient.BillingResponseCode.USER_CANCELED) {
            finishPurchase(call, false, true);
            return;
        }
        if (code == BillingClient.BillingResponseCode.ITEM_ALREADY_OWNED) {
            if (call != null) queryOwned(call, true);
            return;
        }
        if (code != BillingClient.BillingResponseCode.OK || purchases == null) {
            String debug = billingResult.getDebugMessage();
            reject(call, "PURCHASE_FAILED", debug == null || debug.isBlank() ? "결제가 완료되지 않았습니다." : debug);
            return;
        }
        acknowledgeAll(purchases);
        finishPurchase(call, ownsUnlock(purchases), false);
    }

    private void connect(@Nullable Runnable then) {
        if (billingClient.isReady()) {
            if (then != null) then.run();
            return;
        }
        if (then != null) onReady.add(then);
        if (!connecting.compareAndSet(false, true)) return;
        billingClient.startConnection(new BillingClientStateListener() {
            @Override
            public void onBillingSetupFinished(@NonNull BillingResult billingResult) {
                connecting.set(false);
                List<Runnable> queued = new ArrayList<>(onReady);
                onReady.clear();
                if (billingResult.getResponseCode() == BillingClient.BillingResponseCode.OK) {
                    for (Runnable r : queued) r.run();
                } else {
                    for (Runnable r : queued) {
                        // runWhenReady wraps PluginCall — failures handled by query methods
                        r.run();
                    }
                }
            }

            @Override
            public void onBillingServiceDisconnected() {
                connecting.set(false);
            }
        });
    }

    private void runWhenReady(PluginCall call, Runnable action) {
        runWhenReady(call, action, 0);
    }

    private void runWhenReady(PluginCall call, Runnable action, long timeoutMs) {
        AtomicBoolean settled = new AtomicBoolean(false);
        Runnable timeoutTask = () -> {
            if (settled.compareAndSet(false, true)) {
                reject(call, "BILLING_TIMEOUT", "스토어 응답이 없어요. 잠시 후 다시 시도해 주세요.");
            }
        };
        if (timeoutMs > 0) main.postDelayed(timeoutTask, timeoutMs);
        connect(() -> {
            if (timeoutMs > 0) main.removeCallbacks(timeoutTask);
            if (!settled.compareAndSet(false, true)) return;
            if (!billingClient.isReady()) {
                reject(call, "BILLING_UNAVAILABLE", "Google Play 결제를 사용할 수 없습니다.");
                return;
            }
            action.run();
        });
    }

    private interface DetailsCb {
        void accept(@Nullable ProductDetails details);
    }

    private void queryDetails(PluginCall call, DetailsCb cb) {
        QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
                .setProductList(List.of(
                        QueryProductDetailsParams.Product.newBuilder()
                                .setProductId(PRODUCT_ID)
                                .setProductType(BillingClient.ProductType.INAPP)
                                .build()))
                .build();
        billingClient.queryProductDetailsAsync(params, (result, detailsResult) -> {
            if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                reject(call, "QUERY_FAILED", result.getDebugMessage());
                return;
            }
            List<ProductDetails> list = detailsResult == null
                    ? null
                    : detailsResult.getProductDetailsList();
            ProductDetails found = null;
            if (list != null) {
                for (ProductDetails d : list) {
                    if (PRODUCT_ID.equals(d.getProductId())) {
                        found = d;
                        break;
                    }
                }
            }
            cb.accept(found);
        });
    }

    private interface OwnedCb {
        void accept(boolean owned);
    }

    private void queryOwnedThen(PluginCall call, OwnedCb cb) {
        billingClient.queryPurchasesAsync(
                QueryPurchasesParams.newBuilder()
                        .setProductType(BillingClient.ProductType.INAPP)
                        .build(),
                (result, purchases) -> main.post(() -> {
                    if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                        reject(call, "QUERY_FAILED", result.getDebugMessage());
                        return;
                    }
                    List<Purchase> list = purchases != null ? purchases : List.of();
                    if (ownsUnlock(list)) acknowledgeAll(list);
                    cb.accept(ownsUnlock(list));
                }));
    }

    private void queryOwned(PluginCall call, boolean acknowledge) {
        billingClient.queryPurchasesAsync(
                QueryPurchasesParams.newBuilder()
                        .setProductType(BillingClient.ProductType.INAPP)
                        .build(),
                (result, purchases) -> {
                    if (result.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                        reject(call, "QUERY_FAILED", result.getDebugMessage());
                        return;
                    }
                    List<Purchase> list = purchases != null ? purchases : List.of();
                    if (acknowledge) acknowledgeAll(list);
                    boolean unlocked = ownsUnlock(list);
                    if (call == pendingPurchase) {
                        finishPurchase(call, unlocked, false);
                        return;
                    }
                    JSObject out = new JSObject();
                    out.put("unlocked", unlocked);
                    resolve(call, out);
                });
    }

    private void finishPurchase(@Nullable PluginCall call, boolean unlocked, boolean canceled) {
        if (call == null || !purchaseSettled.compareAndSet(false, true)) return;
        pendingPurchase = null;
        JSObject out = new JSObject();
        out.put("unlocked", unlocked);
        if (canceled) out.put("canceled", true);
        resolve(call, out);
    }

    private void resolve(@Nullable PluginCall call, JSObject out) {
        if (call == null) return;
        main.post(() -> {
            try {
                call.resolve(out);
            } catch (Exception ignored) {
                /* 이미 끝난 호출 */
            }
        });
    }

    private void acknowledgeAll(List<Purchase> purchases) {
        for (Purchase p : purchases) {
            if (p.getPurchaseState() != Purchase.PurchaseState.PURCHASED) continue;
            if (p.isAcknowledged()) continue;
            AcknowledgePurchaseParams ack = AcknowledgePurchaseParams.newBuilder()
                    .setPurchaseToken(p.getPurchaseToken())
                    .build();
            billingClient.acknowledgePurchase(ack, ignored -> { });
        }
    }

    private static boolean ownsUnlock(List<Purchase> purchases) {
        for (Purchase p : purchases) {
            if (p.getPurchaseState() != Purchase.PurchaseState.PURCHASED) continue;
            List<String> ids = p.getProducts();
            if (ids != null && ids.contains(PRODUCT_ID)) return true;
        }
        return false;
    }

    @Nullable
    private static String offerTokenOf(@Nullable ProductDetails.OneTimePurchaseOfferDetails offer) {
        if (offer == null) return null;
        String token = offer.getOfferToken();
        if (token == null || token.isBlank()) return null;
        return token;
    }

    @Nullable
    private static ProductDetails.OneTimePurchaseOfferDetails pickOffer(ProductDetails details) {
        List<ProductDetails.OneTimePurchaseOfferDetails> list =
                details.getOneTimePurchaseOfferDetailsList();
        if (list != null && !list.isEmpty()) return list.get(0);
        return details.getOneTimePurchaseOfferDetails();
    }

    private void reject(@Nullable PluginCall call, String code, String message) {
        if (call == null) return;
        if (call == pendingPurchase) {
            purchaseSettled.set(true);
            pendingPurchase = null;
        }
        String text = message == null || message.isBlank() ? code : message;
        main.post(() -> {
            try {
                call.reject(text, code);
            } catch (Exception ignored) {
                /* 이미 끝난 호출 */
            }
        });
    }
}
