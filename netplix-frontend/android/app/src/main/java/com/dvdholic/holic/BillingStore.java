package com.dvdholic.holic;

import android.content.Context;
import android.content.pm.InstallSourceInfo;
import android.content.pm.PackageManager;
import android.os.Build;

/**
 * 원스토어로 설치한 경우만 원스토어 결제.
 * Play 설치본과, Play 스토어가 있는 기기에 덮어쓴 테스트 설치는 Play 결제를 쓴다.
 * 설치 경로가 비었다고 원스토어로 가면 이미 Play에서 산 구매가 복원되지 않고 화면이 멈춘다.
 */
final class BillingStore {

    private BillingStore() {}

    static boolean useGooglePlay(Context ctx) {
        String installer = installerOf(ctx);
        if (isOneStoreInstaller(installer)) return false;
        if (isPlayInstaller(installer)) return true;
        return isInstalled(ctx, "com.android.vending");
    }

    private static boolean isOneStoreInstaller(String installer) {
        return "com.skt.skaf.A000Z00040".equals(installer)
                || "com.kt.om.ktpackageinstaller".equals(installer)
                || "com.lguplus.appstore".equals(installer)
                || "com.onestorecorp.gaa.store".equals(installer);
    }

    private static boolean isInstalled(Context ctx, String packageName) {
        try {
            ctx.getPackageManager().getPackageInfo(packageName, 0);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private static boolean isPlayInstaller(String installer) {
        return "com.android.vending".equals(installer)
                || "com.google.android.feedback".equals(installer);
    }

    private static String installerOf(Context ctx) {
        try {
            PackageManager pm = ctx.getPackageManager();
            String pkg = ctx.getPackageName();
            if (Build.VERSION.SDK_INT >= 30) {
                InstallSourceInfo info = pm.getInstallSourceInfo(pkg);
                String installing = info.getInstallingPackageName();
                String initiating = info.getInitiatingPackageName();
                String originating = info.getOriginatingPackageName();
                if (isPlayInstaller(installing) || isPlayInstaller(initiating)
                        || isPlayInstaller(originating)) {
                    return "com.android.vending";
                }
                if (installing != null && !installing.isEmpty()) return installing;
                return initiating;
            }
            return pm.getInstallerPackageName(pkg);
        } catch (Exception ignored) {
            return null;
        }
    }
}
