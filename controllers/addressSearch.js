module.exports.searchAddresses = async (req, res, next) => {
  try {
    const text = String(req.query.text || "").trim();

    if (text.length < 4 || text.length > 150) {
      return res.status(400).send({
        message: "Informe pelo menos 4 caracteres"
      });
    }

    const apiKey = process.env.GEOAPIFY_API_KEY;

    if (!apiKey) {
      return res.status(500).send({
        message: "Serviço de endereços não configurado"
      });
    }

    const params = new URLSearchParams({
      text,
      format: "json",
      filter: "countrycode:br",
      lang: "pt",
      limit: "5",
      apiKey
    });

    const response = await fetch(
      `https://api.geoapify.com/v1/geocode/autocomplete?${params}`
    );

    if (!response.ok) {
      return res.status(502).send({
        message: "Não foi possível pesquisar endereços"
      });
    }

    const data = await response.json();

    const addresses = (data.results || []).map((item) => ({
      id: item.place_id,
      formatted: item.formatted || "",
      street: item.street || "",
      number: item.housenumber || "",
      neighborhood:
        item.suburb ||
        item.neighbourhood ||
        item.district ||
        "",
      city: item.city || item.municipality || "",
      state: item.state || "",
      stateCode: item.state_code || "",
      zipCode: item.postcode || "",
      latitude: item.lat,
      longitude: item.lon
    }));

    return res.send(addresses);
  } catch (error) {
    next(error);
  }
};