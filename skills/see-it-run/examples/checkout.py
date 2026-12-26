"""Sample module used to demonstrate /see-it-run."""


class CouponError(Exception):
    pass


def lookup_coupon(code):
    raise RuntimeError("would query the database")


def save_order(user, total):
    raise RuntimeError("would write to the database")


def checkout(user, items, code=None):
    """Price a basket, apply a coupon and store the order."""
    if not items:
        raise ValueError("empty basket")

    subtotal = 0
    for item in items:
        if item["qty"] <= 0:
            continue
        line = item["price"] * item["qty"]
        if item["qty"] >= 10:
            line *= 0.9
        subtotal += line

    discount = 0
    if code:
        try:
            coupon = lookup_coupon(code)
            if subtotal >= coupon["min_total"]:
                discount = subtotal * coupon["percent"] / 100
        except CouponError:
            discount = 0

    shipping = 0 if subtotal - discount >= 50 else 4.99
    total = round(subtotal - discount + shipping, 2)
    order_id = save_order(user, total)
    return {"order_id": order_id, "total": total}
