const mongoose = require("mongoose");

function serializeClient(client) {
  return {
    _id: client._id,
    name: client.name,
    email: client.email,
    phone: client.phone,
    addresses: client.addresses,
    createdAt: client.createdAt
  };
}

function normalizeAddress(body = {}) {
  function getValue(field) {
    return typeof body[field] === "string"
      ? body[field].trim()
      : "";
  }

  return {
    label: getValue("label") || "Casa",
    street: getValue("street"),
    number: getValue("number"),
    complement: getValue("complement"),
    neighborhood: getValue("neighborhood"),
    city: getValue("city"),
    state: getValue("state").toUpperCase(),
    zipCode: getValue("zipCode").replace(/\D/g, ""),
    reference: getValue("reference")
  };
}

function validateAddress(address) {
  const requiredFields = [
    "street",
    "number",
    "neighborhood",
    "city",
    "state",
    "zipCode"
  ];

  if (requiredFields.some((field) => !address[field])) {
    return "Preencha todos os campos obrigatórios";
  }

  if (!/^[A-Z]{2}$/.test(address.state)) {
    return "Estado inválido";
  }

  if (!/^\d{8}$/.test(address.zipCode)) {
    return "CEP inválido";
  }

  return null;
}

// MEUS DADOS

module.exports.updateMyData = async (req, res, next) => {
  try {
    const client = req.client;

    const name = typeof req.body.name === "string"
      ? req.body.name.trim()
      : "";

    const phone = typeof req.body.phone === "string"
      ? req.body.phone.replace(/\D/g, "")
      : "";

    if (name.length < 3) {
      return res.status(400).send({
        message: "Nome deve ter pelo menos 3 caracteres"
      });
    }

    if (!/^\d{11}$/.test(phone)) {
      return res.status(400).send({
        message: "Informe um celular válido com DDD"
      });
    }

    client.name = name;
    client.phone = phone;

    await client.save();

    return res.send(serializeClient(client));
  } catch (error) {
    next(error);
  }
};

// CADASTRAR ENDEREÇO

module.exports.addMyAddress = async (req, res, next) => {
  try {
    const client = req.client;
    const address = normalizeAddress(req.body);

    const error = validateAddress(address);

    if (error) {
      return res.status(400).send({
        message: error
      });
    }

    client.addresses.push(address);

    await client.save();

    return res.status(201).send(
      serializeClient(client)
    );
  } catch (error) {
    next(error);
  }
};

// EDITAR ENDEREÇO

module.exports.updateMyAddress = async (req, res, next) => {
  try {
    const client = req.client;
    const { addressId } = req.params;

    if (!mongoose.isValidObjectId(addressId)) {
      return res.status(400).send({
        message: "ID do endereço inválido"
      });
    }

    const savedAddress = client.addresses.id(addressId);

    if (!savedAddress) {
      return res.status(404).send({
        message: "Endereço não encontrado"
      });
    }

    const address = normalizeAddress(req.body);
    const error = validateAddress(address);

    if (error) {
      return res.status(400).send({
        message: error
      });
    }

    savedAddress.set(address);

    await client.save();

    return res.send(serializeClient(client));
  } catch (error) {
    next(error);
  }
};

// EXCLUIR ENDEREÇO

module.exports.deleteMyAddress = async (req, res, next) => {
  try {
    const client = req.client;
    const { addressId } = req.params;

    if (!mongoose.isValidObjectId(addressId)) {
      return res.status(400).send({
        message: "ID do endereço inválido"
      });
    }

    const address = client.addresses.id(addressId);

    if (!address) {
      return res.status(404).send({
        message: "Endereço não encontrado"
      });
    }

    client.addresses.pull({ _id: addressId });

    await client.save();

    return res.send(serializeClient(client));
  } catch (error) {
    next(error);
  }
};