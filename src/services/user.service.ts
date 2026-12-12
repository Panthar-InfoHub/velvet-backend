import { UserFireReportData, UserWithAllData, pagination } from "../lib/types.js";
import { MfTransactionState } from "../prisma/generated/prisma/enums.js";
import {
    FdTransactionOrderByWithRelationInput,
    FdTransactionWhereInput,
    UserCreateInput
} from "../prisma/generated/prisma/models.js";
import { db } from "../server.js";
import { user_finance_service } from "./onboarding/user.finance.service.js";
import { user_assets_service } from "./onboarding/user.assets.service.js";
import { user_insurance_service } from "./onboarding/user.insurance.service.js";
import { user_loan_service } from "./onboarding/user.loan.service.js";
import { user_goal_service, UserGoalServiceClass } from "./onboarding/user.goal.service.js";
import { hash_mpin, compare_mpin } from "../lib/utils.js";
import { generate_JWT } from "../middleware/jwt.js";
import AppError from "../middleware/error.middleware.js";
import { redis } from "../lib/redis.js";
import logger from "../middleware/logger.js";


type GetUserFdDataInput = {
    pagination?: pagination;
    user_id: string;
    order?: FdTransactionOrderByWithRelationInput | FdTransactionOrderByWithRelationInput[];
    query?: FdTransactionWhereInput;
}

type GetAllUserDataOptions = {
    user_finance?: boolean;
    user_assets?: boolean;
    user_insurance?: boolean;
    user_loan?: boolean;
    user_goals?: boolean;
    user_bank_details?: boolean;
    kyc_types?: boolean;
    mfKycIdentities?: boolean;
    onboarding?: boolean;
    is_velvet?: boolean;
}



class UserServiceClass {

    async create_user(data: UserCreateInput) {

        return await db.user.upsert({
            where: {
                phone_no: data.phone_no ?? "",
            },
            update: {
                ...data
            },
            create: {
                ...data
            }
        });
    }

    async update_user(user_id: string, data: Partial<UserCreateInput>) {
        return await db.user.upsert({
            where: {
                id: user_id
            },
            update: {
                ...data
            },
            create: {
                ...data
            }
        });
    }

    async patch_user(user_id: string, data: any) {
        if (data.mpin) {
            // Setting a new pin always (re)activates it - covers first-time setup and changing
            // an existing pin identically, no separate "change" path needed.
            data.mpin = await hash_mpin(data.mpin);
            data.mpin_is_setup = true;
            data.mpin_enabled = true;
        } else if (typeof data.mpin_enabled === "boolean") {
            const user = await db.user.findUnique({
                where: { id: user_id },
                select: { mpin_is_setup: true },
            });

            if (data.mpin_enabled && !user?.mpin_is_setup) {
                throw new AppError(
                    "Cannot enable pin login before a pin has been set",
                    400,
                    "MPIN_NOT_SETUP",
                );
            }
        }

        const updated_user = await db.user.update({
            where: { id: user_id },
            data: { ...data },
        });
        delete updated_user.mpin;
        delete updated_user.email_hash;
        delete updated_user.phone_hash;
        return updated_user;
    }

    async verify_mpin(user_id: string, mpin: string): Promise<{ is_verified: boolean; token: string; refresh_token: string; }> {
        const user = await db.user.findUnique({
            where: { id: user_id },
        });

        // mpin_enabled also covers the case where a pin exists but the user switched it off -
        // the hash would still match, but pin login shouldn't work while disabled.
        if (!user || !user.mpin || !user.mpin_enabled) return {
            is_verified: false,
            token: "",
            refresh_token: ""
        };

        const refresh_token = generate_JWT(user, "30d");

        const updated_user = await user_service.update_user(user_id, {
            refresh_token: refresh_token
        });
        const token = generate_JWT(updated_user);



        return {
            is_verified: await compare_mpin(mpin, user.mpin),
            token: token,
            refresh_token: refresh_token
        }
    }

    async get_user_by_phone(phone_no: string) {
        return await db.user.findUnique({
            where: { phone_no: phone_no },
            include: {
                user_bank_details: {
                    orderBy: [
                        { is_primary: 'desc' },
                        { updatedAt: 'desc' }
                    ]
                },
                // mfKycIdentities: true,
            }
        });
    }

    // Runs against ciphertext - extended-db rewrites the `email` filter to the `email_hash`
    // blind index, so this is a real unique lookup and not a full scan.
    async get_user_by_email(email: string) {
        return await db.user.findUnique({ where: { email } });
    }

    get_user_by_refresh_token(refresh_token: string) {
        return db.user.findFirst({
            where: {
                refresh_token: refresh_token
            }
        });
    }



    async get_user_by_id(user_id: string) {
        return await db.user.findUnique({
            where: {
                id: user_id
            }
        });
    }


    async get_user_by_usr(usr: string) {
        return await db.user.findUnique({
            where: {
                id: usr
            }
        });
    }


    async delete_user(user_id: string) {
        return await db.user.delete({
            where: {
                id: user_id
            }
        });
    }


    async get_user_fire_report_data(user_id: string) {
        return await db.user.findUnique({
            where: { id: user_id },
            include: {
                user_finance: true,
                user_assets: {
                    select: {
                        id: true,
                        user_id: true,
                        mutual_funds: true,
                        stocks: true,
                        fd: true,
                        gold: true,
                        cash_saving: true,
                    }
                },
                user_insurance: true,
                user_loan: true,
                user_goals: {
                    where: {
                        status: { notIn: ["DELETED", "CANCELLED", "COMPLETED"] },
                    },
                    include: { retirement_details: true },
                },
            }
        });
    }


    async get_all_user_data(user_id: string, options?: GetAllUserDataOptions) {
        const user = await db.user.findUnique({
            where: {
                id: user_id
            },
            include: {
                user_finance: options?.user_finance ?? false,
                user_assets: options?.user_assets ?? false,
                user_insurance: options?.user_insurance ?? false,
                user_loan: options?.user_loan ?? false,
                user_goals: options?.user_goals
                    ? {
                        where: options?.is_velvet
                            ? { status: { not: "DELETED" } }
                            : { status: { not: "DELETED" }, goal_type_id: { in: [1, 2, 3, 4, 5, 6] } },
                        orderBy: { createdAt: "desc" },
                        include: {
                            holdings: UserGoalServiceClass.HOLDINGS_INCLUDE,
                            retirement_details: true,
                        },
                    }
                    : false,
                user_bank_details: options?.user_bank_details ?? false,
                onboarding: options?.onboarding ?? false,
                kyc_profile: true
                // kyc_types: options?.kyc_types ? {
                //     select: {
                //         kyc_type: true,
                //         status: true,
                //     }
                // } : false,
                // mfKycIdentities: options?.mfKycIdentities ?? false,
            }
        });

        delete user?.mpin;
        return user
    }

    async discard_user_onboarding(user_id: string) {
        await db.$transaction(async (tx) => {
            await tx.user.update({
                where: { id: user_id },
                data: {
                    full_name: null,
                    city: null,
                    dob: null,
                    email: null,
                    meta_data: {
                        onboarding_stage: 0,
                        is_onboarding_completed: false,
                    },
                },
            });

            await user_finance_service.delete(user_id, tx as any);
            await user_assets_service.delete(user_id, tx as any);
            await user_insurance_service.delete(user_id, tx as any);
            await user_loan_service.delete_all_loans(user_id, tx as any);
            await user_goal_service.delete_all_goals(user_id, tx as any);
        });
    }




    async get_user_fd_data({ pagination, user_id, order, query }: GetUserFdDataInput) {
        // const { page, limit } = pagination;
        const page = pagination?.page ?? 1;
        const limit = pagination?.limit ?? 50;
        const offset = (page - 1) * limit;

        const where: FdTransactionWhereInput = {
            ...(query ?? {}),
            user_id,
            status: { in: ["PAYMENT_SUCCESS", "VKYC_PENDING", "VKYC_FAILED", "VKYC_COMPLETED", "FD_CREATED", "MATURED", "PREMATURE_WITHDRAWN"] }
        };

        const [total, fd_transactions] = await Promise.all([
            db.fdTransaction.count({ where }),
            db.fdTransaction.findMany({
                where,
                select: {
                    id: true,
                    amount: true,
                    roi_at_booking: true,
                    tenure_at_booking: true,
                    fd_issued_at: true,
                    status: true,
                    maturity_amount: true,
                    maturity_date: true,
                    is_vkyc_pending: true,
                    vkyc_failure_reason: true,
                    user: {
                        select: {
                            id: true,
                            full_name: true,
                            email: true,
                        }
                    },
                    product: {
                        select: {
                            issuer: {
                                select: {
                                    logo_url: true,
                                    display_name: true,
                                }
                            }
                        }
                    }
                },
                skip: offset,
                take: limit,
                orderBy: order ?? { fd_issued_at: 'desc' }
            })
        ]);

        return {
            fd_transactions,
            pagination: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
            }
        };
    }



    async get_user_fd_transaction_by_id({ user_id, transaction_id }: { user_id: string, transaction_id: string }) {
        return await db.fdTransaction.findFirst({
            where: {
                id: transaction_id,
                user_id: user_id,
            },
            select: {
                id: true,
                user_id: true,
                payment_completed_at: true,
                is_vkyc_pending: true,
                amount: true,
                roi_at_booking: true,
                tenure_at_booking: true,
                payout_frequency: true,
                status: true,
                maturity_amount: true,
                maturity_date: true,
                maturity_instruction: true,
                payment_tx_id: true,
                fd_account_number: true,
                onboarded_at: true,
                vkyc_completed_at: true,
                fd_issued_at: true,
                refund_date: true,
                vkyc_failure_reason: true,
                failure_reason: true,
                createdAt: true,
                updatedAt: true,
                product: {
                    select: {
                        id: true,
                        issuer_id: true,
                        issuer: {
                            select: {
                                id: true,
                                full_name: true,
                                display_name: true,
                                issuer_type: true,
                                logo_url: true,
                                banner_url: true,
                                rating_text: true
                            }
                        }
                    }
                }
            }
        });
    }

    /**
     * Aggregates portfolio data from MF and FD investments
     * Calculates total values, returns, and allocation percentages
     */
    aggregate_portfolio_data = (mf_investment_data: any, fd_transactions: any[] = []) => {
        const mf_current_value = mf_investment_data?.current_value || 0;
        const mf_invested_amount = mf_investment_data?.invested_amount || 0;
        const mf_total_returns = mf_investment_data?.total_returns || 0;
        const mf_return_percent = mf_investment_data?.return_percent || 0;

        // Calculate FD aggregates
        const fd_aggregates = fd_transactions.reduce(
            (acc: any, fd: any) => {
                const fd_amount = Number(fd.amount) || 0;
                const has_maturity = Number(fd.maturity_amount) > 0;
                const fd_maturity = has_maturity ? Number(fd.maturity_amount) : fd_amount;
                const fd_returns = has_maturity ? (fd_maturity - fd_amount) : 0;

                acc.invested_amount += fd_amount;
                acc.current_value += fd_maturity;
                acc.total_returns += fd_returns;
                acc.count += 1;
                return acc;
            },
            {
                invested_amount: 0,
                current_value: 0,
                total_returns: 0,
                count: 0,
            }
        );

        // Calculate totals
        const total_invested = mf_invested_amount + fd_aggregates.invested_amount;
        const total_current_value = mf_current_value + fd_aggregates.current_value;
        const total_returns = mf_total_returns + fd_aggregates.total_returns;
        const total_items_count = (mf_investment_data?.items_count || 0) + fd_aggregates.count;

        // Calculate allocation percentages (avoid division by zero)
        const mf_allocation_percent =
            total_current_value > 0
                ? Number(((mf_current_value / total_current_value) * 100).toFixed(2))
                : 0;

        const fd_allocation_percent =
            total_current_value > 0
                ? Number(((fd_aggregates.current_value / total_current_value) * 100).toFixed(2))
                : 0;

        const total_return_percent =
            total_invested > 0
                ? Number(((total_returns / total_invested) * 100).toFixed(2))
                : 0;

        const mf_one_day_return = mf_investment_data?.one_day_return || 0;
        const mf_one_day_return_percent = mf_investment_data?.one_day_return_percent || 0;
        const mf_xirr = mf_investment_data?.xirr ?? null;

        return {
            total_investments: {
                current_value: Number(total_current_value.toFixed(2)),
                total_returns: Number(total_returns.toFixed(2)),
                return_percent: total_return_percent,
                allocation: {
                    mutual_funds: {
                        value: Number(mf_current_value.toFixed(2)),
                        percent: mf_allocation_percent,
                        invested_amount: Number(mf_invested_amount.toFixed(2)),
                        total_returns: Number(mf_total_returns.toFixed(2)),
                        return_percent: mf_return_percent,
                        one_day_return: Number(mf_one_day_return.toFixed(2)),
                        one_day_return_percent: Number(mf_one_day_return_percent.toFixed(2)),
                        xirr: mf_xirr,
                    },
                    fixed_deposits: {
                        value: Number(fd_aggregates.current_value.toFixed(2)),
                        percent: fd_allocation_percent,
                    },
                },
            },
            invested_amount_breakdown: {
                invested_amount: Number(total_invested.toFixed(2)),
                invested_items_count: total_items_count,
                returns_amount: Number(total_returns.toFixed(2)),
                returns_percent: total_return_percent,
            },
        };
    };

    /** Fetches positive-unit MF holdings with product metadata needed for portfolio cards and metrics. */
    get_user_holdings_for_portfolio = async (
        user_id: string,
        isin_filter?: { in?: string[]; notIn?: string[] }
    ) => {
        return await db.mfHolding.findMany({
            where: {
                user_id,
                units: { gt: 0 },
                ...(isin_filter ? { isin: isin_filter } : {}),
            },
            include: {
                mf_product: {
                    select: {
                        id: true,
                        name: true,
                        img_url: true,
                        metrics: {
                            select: {
                                nav_change_pct: true,
                            },
                        },
                        scheme_plan: {
                            select: {
                                sub_category: true,
                                fund_category: true,
                            },
                        },
                    },
                },
            },
            orderBy: { current_value: "desc" },
        });
    };

    /** Computes MF summary totals, 1-day return, and value-weighted XIRR across holdings. */
    calculate_mf_summary = (holdings: any[]) => {
        let total_mf_1d_return = 0;
        let total_weighted_xirr = 0;
        let total_xirr_weight = 0;

        for (const h of holdings) {
            const current = Number(h.current_value);
            const nav_change_pct = h.mf_product?.metrics?.nav_change_pct != null
                ? Number(h.mf_product.metrics.nav_change_pct)
                : 0;

            if (nav_change_pct !== 0 && current > 0) {
                total_mf_1d_return += (current * nav_change_pct) / 100;
            }

            if (h.xirr != null && current > 0) {
                total_weighted_xirr += current * Number(h.xirr);
                total_xirr_weight += current;
            }
        }

        const total_mf_current_value = Number(holdings.reduce((sum, h) => sum + Number(h.current_value), 0).toFixed(2));
        const total_mf_invested_amount = Number(holdings.reduce((sum, h) => sum + Number(h.invested_amount), 0).toFixed(2));
        const total_mf_returns = Number((total_mf_current_value - total_mf_invested_amount).toFixed(2));
        const total_mf_return_percent = total_mf_invested_amount > 0
            ? Number(((total_mf_returns / total_mf_invested_amount) * 100).toFixed(2))
            : 0;

        const prev_day_val = total_mf_current_value - total_mf_1d_return;
        const total_mf_1d_return_percent = prev_day_val > 0
            ? Number(((total_mf_1d_return / prev_day_val) * 100).toFixed(2))
            : 0;

        const total_mf_xirr = total_xirr_weight > 0
            ? Number((total_weighted_xirr / total_xirr_weight).toFixed(2))
            : null;

        return {
            current_value: total_mf_current_value,
            invested_amount: total_mf_invested_amount,
            total_returns: total_mf_returns,
            return_percent: total_mf_return_percent,
            one_day_return: Number(total_mf_1d_return.toFixed(2)),
            one_day_return_percent: total_mf_1d_return_percent,
            xirr: total_mf_xirr,
        };
    };

    /** Groups holdings by ISIN into fund cards, annotates active SIP status, and computes MF summary. */
    build_mf_portfolio = async (user_id: string, holdings: any[]) => {
        const ACTIVE_SIP_STATES: MfTransactionState[] = [
            MfTransactionState.ACTIVE,
            MfTransactionState.CONFIRMED,
            MfTransactionState.SUBMITTED,
        ];

        const isins = holdings.map((h) => h.isin);
        const purchase_plans = isins.length > 0
            ? await db.mfTransactionPlan.findMany({
                where: {
                    user_id,
                    plan_type: "PURCHASE",
                    scheme: { in: isins },
                    state: { in: ACTIVE_SIP_STATES },
                },
                orderBy: { createdAt: "desc" },
            })
            : [];

        const plans_by_isin = new Map<string, typeof purchase_plans>();
        for (const plan of purchase_plans) {
            const list = plans_by_isin.get(plan.scheme) || [];
            list.push(plan);
            plans_by_isin.set(plan.scheme, list);
        }

        // One card per fund, not per folio - a fund held across two folios is combined.
        const by_fund = new Map<string, any>();
        for (const h of holdings) {
            const invested = Number(h.invested_amount);
            const current = Number(h.current_value);
            const holding_units = Number(h.units);
            const holding_redeemable = Number(h.redeemable_units ?? h.units);
            const existing = by_fund.get(h.isin);

            const folio_item = {
                holding_id: h.id,
                folio_number: h.folio_number,
                units: Number(holding_units.toFixed(4)),
                redeemable_units: Number(holding_redeemable.toFixed(4)),
                amount: Number(invested.toFixed(2)),
                current_value: Number(current.toFixed(2)),
            };

            if (!existing) {
                by_fund.set(h.isin, {
                    id: h.id,
                    isin: h.isin,
                    title: h.mf_product?.name ?? h.fund_name ?? "Mutual Fund",
                    img_url: h.mf_product?.img_url ?? "",
                    amount: invested,
                    category: h.mf_product?.scheme_plan?.fund_category ?? "Other",
                    sub_category: h.mf_product?.scheme_plan?.sub_category ?? "Other",
                    nav_as_on: h.nav_as_on,
                    curr_nav: h.nav,
                    avg_nav: h.avg_nav,
                    xirr: h.xirr ? Number(h.xirr) : null,
                    return_percentage: h.absolute_return,
                    current_value: current,
                    bal_units: holding_units,
                    redeemable_units: holding_redeemable,
                    folios: [folio_item],
                });
            } else {
                existing.amount += invested;
                existing.current_value += current;
                existing.bal_units += holding_units;
                existing.redeemable_units += holding_redeemable;
                existing.folios.push(folio_item);
            }
        }

        const mutual_funds = Array.from(by_fund.values()).map((f: any) => {
            const fund_plans = plans_by_isin.get(f.isin) || [];
            const active_sip = fund_plans.find(
                (p) => p.systematic === true && ACTIVE_SIP_STATES.includes(p.state)
            );

            return {
                id: f.id,
                title: f.title,
                is_sip: Boolean(active_sip),
                category: f.category,
                sub_category: f.sub_category,
                nav_as_on: f.nav_as_on,
                xirr: f.xirr,
                curr_nav: f.curr_nav,
                avg_nav: f.avg_nav,
                return_percentage: f.return_percentage,
                amount: Number(f.amount.toFixed(2)),
                current_value: Number(f.current_value.toFixed(2)),
                return: Number((f.current_value - f.amount).toFixed(2)),
                folio: f.folios[0]?.folio_number,
                folios: f.folios,
                bal_units: Number(f.bal_units.toFixed(4)),
                redeemable_units: Number(f.redeemable_units.toFixed(4)),
                img_url: f.img_url,
            };
        });

        const mf_summary = this.calculate_mf_summary(holdings);
        const investment_data = {
            ...mf_summary,
            items_count: mutual_funds.length,
        };

        return { mf_summary, mutual_funds, investment_data };
    };

    /** Maps raw FD transactions into the portfolio response item shape. */
    map_fd_investment_items = (fd_transactions: any[] = []) => {
        return fd_transactions.map((fd: any) => ({
            id: fd.id,
            title: fd.product?.issuer?.display_name || "Fixed Deposit",
            category: "Fixed Deposit",
            amount: Number(fd.amount),
            start_date: fd.fd_issued_at,
            maturity_date: fd.maturity_date
                ? new Date(fd.maturity_date).toLocaleDateString("en-GB", {
                    day: "2-digit",
                    month: "short",
                    year: "numeric"
                })
                : null,
            return: Number(fd.maturity_amount) > 0 ? Number(fd.maturity_amount) - Number(fd.amount) : 0,
            roi: Number(fd.roi_at_booking) || 0,
            tenure_days: fd.tenure_at_booking || 0,
            status: fd.status,
            maturity_amount: Number(fd.maturity_amount) || 0,
            is_vkyc_pending: fd.is_vkyc_pending,
            vkyc_failure_reason: fd.vkyc_failure_reason,
            issuer_logo: fd.product?.issuer?.logo_url
        }));
    };

    /** Builds the cached summary shape consumed by GET /user, net worth snapshots, and FIRE reports. */
    build_portfolio_summary_payload = (portfolio_aggregates: any) => ({
        portfolio_value: portfolio_aggregates.total_investments.current_value,
        mutual_funds: portfolio_aggregates.total_investments.allocation.mutual_funds.value,
        fixed_deposits: portfolio_aggregates.total_investments.allocation.fixed_deposits.value,
        total_returns: portfolio_aggregates.total_investments.total_returns,
        return_percent: portfolio_aggregates.total_investments.return_percent,
        total_invested: portfolio_aggregates.invested_amount_breakdown.invested_amount,
        portfolio_aggregates,
    });

    /**
     * Gets user portfolio summary (MF + FD aggregates).
     * Uses Redis cache with 1-day TTL to avoid heavy recalculations across endpoints.
     */
    get_user_portfolio_summary = async (user_id: string) => {
        const cache_key = `portfolio:${user_id}:summary`;

        try {
            const cached = await redis.get(cache_key);
            if (cached) {
                logger.debug(`Cache hit for portfolio summary of User ID: ${user_id}`);
                return JSON.parse(cached as string);
            }
        } catch (err: any) {
            logger.warn(`Redis get failed for portfolio summary ${user_id}: ${err?.message}`);
        }

        const holdings = await db.mfHolding.findMany({
            where: { user_id },
            select: { isin: true, invested_amount: true, current_value: true },
        });

        const mf_current_value = holdings.reduce((sum, h) => sum + Number(h.current_value), 0);
        const mf_invested_amount = holdings.reduce((sum, h) => sum + Number(h.invested_amount), 0);

        const mf_investment_data = {
            current_value: Number(mf_current_value.toFixed(2)),
            invested_amount: Number(mf_invested_amount.toFixed(2)),
            total_returns: Number((mf_current_value - mf_invested_amount).toFixed(2)),
            return_percent: mf_invested_amount > 0
                ? Number((((mf_current_value - mf_invested_amount) / mf_invested_amount) * 100).toFixed(2))
                : 0,
            items_count: new Set(holdings.map(h => h.isin)).size,
        };

        const fd_response = await this.get_user_fd_data({ user_id, order: { fd_issued_at: 'desc' } });
        const fd_transactions = fd_response.fd_transactions || [];

        const portfolio_aggregates = this.aggregate_portfolio_data(
            mf_investment_data,
            fd_transactions
        );

        const summary = {
            portfolio_value: portfolio_aggregates.total_investments.current_value,
            mutual_funds: portfolio_aggregates.total_investments.allocation.mutual_funds.value,
            fixed_deposits: portfolio_aggregates.total_investments.allocation.fixed_deposits.value,
            total_returns: portfolio_aggregates.total_investments.total_returns,
            return_percent: portfolio_aggregates.total_investments.return_percent,
            total_invested: portfolio_aggregates.invested_amount_breakdown.invested_amount,
            portfolio_aggregates,
        };

        try {
            await redis.set(cache_key, JSON.stringify(summary), { EX: 86400 });
        } catch (err: any) {
            logger.warn(`Redis set failed for portfolio summary ${user_id}: ${err?.message}`);
        }

        return summary;
    };

    set_cached_portfolio_summary = async (user_id: string, summary: any) => {
        const cache_key = `portfolio:${user_id}:summary`;
        try {
            await redis.set(cache_key, JSON.stringify(summary), { EX: 86400 });
        } catch (err: any) {
            logger.warn(`Redis set failed for portfolio summary ${user_id}: ${err?.message}`);
        }
    };

    invalidate_user_portfolio_cache = async (user_id: string) => {
        try {
            await redis.del(`portfolio:${user_id}:summary`);
            logger.debug(`Invalidated portfolio cache for User ID: ${user_id}`);
        } catch (err: any) {
            logger.warn(`Failed to delete portfolio cache for ${user_id}: ${err?.message}`);
        }
    };
}

export const user_service = new UserServiceClass();