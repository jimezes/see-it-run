/** Sample class used to demonstrate /see-it-run on a language that is not run directly. */
public class ShippingCost {
    static final int CENTS_PER_KG = 120;

    private final RateService rates;

    ShippingCost(RateService rates) {
        this.rates = rates;
    }

    /** Shipping price in cents. */
    public int quote(int grams, String zone, int parcels) {
        if (grams <= 0 || parcels < 0) {
            throw new IllegalArgumentException("invalid parcel");
        }
        int perParcel = grams / parcels;
        int cents = 0;
        switch (zone) {
            case "REMOTE":
                cents += 500;
                // falls through: remote also pays the national fee
            case "NATIONAL":
                cents += 250;
                break;
            case "LOCAL":
                cents += 100;
                break;
            default:
                cents += rates.lookup(zone);
        }
        for (int left = perParcel; left > 0; left -= 1000) {
            cents += CENTS_PER_KG;
        }
        return cents * parcels;
    }
}
